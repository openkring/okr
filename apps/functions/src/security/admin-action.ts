// Critical admin actions (spec 1.228 §4.7, rules T1–T5): every privileged action of the auth callables
// (impersonate, set a password, change a login email or Benutzername, list users, admin reset mail, …) is
// recorded as an `adminAction` activity of the admin and judged by `evaluateAdminRules`. A refused
// authorization is recorded with `details.denied` and raises nothing; a `listUsers` lookup is only counted
// and raises only on T4 (adminBurst). A credential change also records a `credentialChange` activity of the
// target (an activity, no event). Never logged: passwords, custom tokens, reset links.
//
// `recordAdminAction` resolves within ACTIVITY_CHECK_BUDGET_MS and never throws, so it never changes the
// answer of the handler that logs. Call sites still go through `logAdminAction` (auth/admin-log.ts), which
// adds its own catch.
import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { evaluateAdminRules } from '@okr/security-event-util';
import type { AdminAction } from '@okr/security-event-util';
import { UserCollection } from '@okr/shared-models';
import type { Roles, SecurityActivityModel } from '@okr/shared-models';
import { isOperatorUserData } from '@okr/shared-util-functions';
import { safeErrorCode } from '../_shared/error-code';
import { recordActivity } from './activity';
import { checkActivity, countSince, withinBudget } from './activity-check';
import type { CheckedActivity, Decide } from './activity-check';
import { isPrivilegedRoles } from './session-signals';
import { MAX_ID } from './limits';

export interface AdminActionInput {
  action: AdminAction;
  byUid: string;
  /** the admin's app tenant; empty = read from users/{byUid}.tenants[0] */
  tenantId: string;
  /** '' when the action has no single target (a list) */
  targetUid: string;
  targetPersonKey?: string;
  /** a second account whose login changes too (swapLoginEmail: the newcomer) */
  secondTargetUid?: string;
  emailChanged?: boolean;
  initialPassword?: boolean;
  /** the admin authorization was refused: recorded, never raised */
  denied?: boolean;
  ip: string;
  userAgent: string;
  impersonatedBy?: string;
  functionName: string;
  /** securityConfig: the old and new `app-config.security` (stable JSON; it holds no secrets) */
  before?: string;
  after?: string;
  /** a trigger's writer authType, kept so the runtime value can be confirmed */
  authType?: string;
  /** record under this activity id, once (a trigger's redelivered CloudEvent records and raises nothing) */
  id?: string;
}

const HOUR_MS = 60 * 60 * 1000;

/** The credential kind a successful action changes on its target, or undefined. */
function credentialKindOf(i: AdminActionInput): 'password' | 'email' | 'loginId' | undefined {
  if (i.action === 'setPassword') return 'password';
  if (i.action === 'swapLoginEmail' || (i.action === 'updateLogin' && i.emailChanged)) return 'email';
  if (i.action === 'setLoginId') return 'loginId';
  return undefined;
}

interface TargetInfo { privileged: boolean; personKey: string }

/** T5: the target holds admin / privileged (an accounting role) or is the operator. A failed read counts as not privileged. */
async function targetOf(uid: string): Promise<TargetInfo> {
  if (!uid) return { privileged: false, personKey: '' };
  try {
    const data = (await getFirestore().collection(UserCollection).doc(uid).get()).data();
    return {
      privileged: isPrivilegedRoles(data?.['roles'] as Roles | undefined) || isOperatorUserData(data),
      personKey: typeof data?.['personKey'] === 'string' ? data['personKey'] : '',
    };
  } catch (error) {
    logger.warn(`recordAdminAction: reading the target failed (${safeErrorCode(error)})`);
    return { privileged: false, personKey: '' };
  }
}

/** Who a user is, from one read of `users/{uid}`: its app tenant (`tenants[0]`), person and login name. */
export interface UserOf { tenantId: string; personKey: string; loginName: string }

/** The tenant, person and login name of a user; '' each when missing or when the read fails. Never throws. */
export async function userOf(uid: string): Promise<UserOf> {
  try {
    const snap = await getFirestore().collection(UserCollection).doc(uid).get();
    const tenants = snap.get('tenants') as unknown;
    const text = (field: string): string => { const v = snap.get(field) as unknown; return typeof v === 'string' ? v : ''; };
    return {
      tenantId: Array.isArray(tenants) && typeof tenants[0] === 'string' ? tenants[0] : '',
      personKey: text('personKey'),
      loginName: text('loginEmail'),
    };
  } catch {
    return { tenantId: '', personKey: '', loginName: '' };
  }
}

/** The app tenant of a user (`users/{uid}.tenants[0]`); '' when it has none or the read fails. Never throws. */
export async function tenantOf(uid: string): Promise<string> {
  return (await userOf(uid)).tenantId;
}

/** A successful admin action of `action` (refusals are not counted). */
const isDone = (action: AdminAction) => (a: SecurityActivityModel): boolean =>
  a.details?.['action'] === action && a.details?.['denied'] !== 'true';

async function runAdminAction(i: AdminActionInput): Promise<void> {
  const now = new Date();
  const [tenantId, target, second] = await Promise.all([
    i.tenantId ? Promise.resolve(i.tenantId) : tenantOf(i.byUid),
    targetOf(i.targetUid),
    i.secondTargetUid ? targetOf(i.secondTargetUid) : Promise.resolve(undefined),
  ]);
  const targetPersonKey = i.targetPersonKey || target.personKey;
  const tenants = tenantId ? [tenantId] : [];
  const origin = {
    at: now.toISOString(),
    ip: i.ip,
    userAgent: i.userAgent.slice(0, 512),
    functionName: i.functionName,
    ...(i.impersonatedBy ? { impersonatedBy: i.impersonatedBy } : {}),
  };
  const activity: CheckedActivity = {
    type: 'adminAction',
    tenants,
    uid: i.byUid,
    ...origin,
    details: {
      action: i.action,
      by: i.byUid,
      target: i.targetUid,
      ...(targetPersonKey ? { targetPersonKey } : {}),
      ...(i.secondTargetUid ? { secondTarget: i.secondTargetUid } : {}),
      ...(i.denied ? { denied: 'true' } : {}),
      ...(i.before !== undefined ? { before: i.before } : {}),
      ...(i.after !== undefined ? { after: i.after } : {}),
      ...(i.authType !== undefined ? { authType: i.authType } : {}),
    },
  };

  const decide: Decide = (ctx) => {
    const lastHour = (action: AdminAction): number =>
      countSince(ctx.activities, 'adminAction', HOUR_MS, now, isDone(action)) + (!i.denied && i.action === action ? 1 : 0);
    const r = evaluateAdminRules({
      action: i.action,
      emailChanged: !!i.emailChanged,
      initialPassword: !!i.initialPassword,
      adminTakeoverWithin24h: ctx.takeoverWithin24h,
      lastHour: { impersonate: lastHour('impersonate'), setPassword: lastHour('setPassword'), listUsers: lastHour('listUsers') },
      targetPrivileged: target.privileged || !!second?.privileged,
    });
    const raise = !i.denied && (i.action !== 'listUsers' || r.rules.includes('adminBurst'));
    return { type: 'adminAction', rules: r.rules, score: r.score, raise };
  };

  const kind = i.denied ? undefined : credentialKindOf(i);
  const credentialChange = async (uid: string, personKey: string): Promise<void> => {
    try {
      await recordActivity({
        type: 'credentialChange', tenants, uid, ...(personKey ? { personKey } : {}), ...origin,
        details: { kind: kind ?? '', by: i.byUid, action: i.action },
      });
    } catch (error) {
      logger.warn(`recordAdminAction: credentialChange of ${i.functionName} not recorded (${safeErrorCode(error)})`);
    }
  };
  await Promise.all([
    checkActivity(activity, i.ip, decide, i.id ? { id: i.id, onIdTaken: async () => undefined } : {}),
    kind && i.targetUid ? credentialChange(i.targetUid, targetPersonKey) : Promise.resolve(),
    kind && i.secondTargetUid ? credentialChange(i.secondTargetUid, second?.personKey ?? '') : Promise.resolve(),
  ]);
}

/**
 * Records an admin action of `i.byUid` and raises its `adminAction` event (spec 1.228 §4.7, T1–T5). Awaited by
 * the handler after its success (or before throwing a refusal); resolves within ACTIVITY_CHECK_BUDGET_MS and
 * never throws. Without `byUid` nothing is recorded.
 */
export async function recordAdminAction(i: AdminActionInput): Promise<void> {
  if (!i.byUid) return;
  const input: AdminActionInput = {
    ...i,
    byUid: i.byUid.slice(0, MAX_ID),
    targetUid: (i.targetUid ?? '').slice(0, MAX_ID),
    ...(i.secondTargetUid ? { secondTargetUid: i.secondTargetUid.slice(0, MAX_ID) } : {}),
  };
  await withinBudget(runAdminAction(input).catch((error: unknown) => {
    logger.warn(`recordAdminAction: ${i.functionName} failed (${safeErrorCode(error)})`);
  }));
}
