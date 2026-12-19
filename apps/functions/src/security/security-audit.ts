// The real-time audit path (spec 1.228, Plan E): a log sink sends Cloud Audit Log entries to the topic
// `security-audit`; `classifyAuditEntry` turns one into a finding of W1, W4-W6, W9 (type `ransomware`), of C1-C4
// (type `infraChange`), into a client-side password / email change (recordCredentialChange) or into a disabled or deleted
// operator account (operator-accounts.ts). The sweep's own heartbeat entry is only noted (audit-heartbeat.ts).
//
// - Never throws and never retries: an unreadable entry is logged (method and code only), an irrelevant one is not, and both are
//   acknowledged. No principal, resource or message text reaches the log; they go into event and activity fields.
// - Once per entry: the activity id `audit_<hash16(insertId)>` is created before anything is raised, so a
//   redelivered message records and raises nothing. The alarm is not lost on an error: the raise is tried again, a
//   raise that fails for good is marked on the activity (`details.raiseFailed`) and done by a redelivery, and an
//   activity that cannot be written does not stop the raise.
// - Inside a deploy or maintenance window (asked with the time of the act) a C finding is an activity only, and a
//   W finding raises without the automatic lock. The lock also stays off while the window cannot be read.
// - Our own service account: SECURITY_RUNTIME_SA, else the identity of this function from the metadata server.
//   While it is unknown our own work cannot be told apart: nothing may lock, and secret and credential findings
//   are only logged.
// - No lock either while the entry does not say what changed: see `mayLock`.
//
// The settings are plain environment variables, not params: `firebase deploy` prompts for every param without a
// value in a dotenv file, even for one with a default (see auth/login-with-login-id.ts).
// - SECURITY_RUNTIME_SA: overrides the own service account.
// - SECURITY_TRUSTED_EXPORTERS: comma-separated principals that may export Firestore. Empty: every export raises.
// - SECURITY_CANARY_BUCKET: the bucket of the decoy object. Empty: W9 never fires here.
import { isIP } from 'node:net';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { onMessagePublished } from 'firebase-functions/v2/pubsub';
import { AUDIT_HEARTBEAT_OBJECT, classifyAuditEntry, INFRA_RULE_SCORES, isAuditHeartbeat, RANSOMWARE_RULE_SCORES } from '@okr/security-event-util';
import type { AuditContext, AuditFinding, InfraRuleId, RansomwareRuleId } from '@okr/security-event-util';
import { SecurityActivityCollection, UserCollection } from '@okr/shared-models';
import { safeErrorCode } from '../_shared/error-code';
import { recordActivity } from './activity';
import { withinBudget } from './activity-check';
import { tenantOf } from './admin-action';
import { noteAuditHeartbeat } from './audit-heartbeat';
import { hash16 } from './counters';
import { recordCredentialChange } from './credential-change';
import { windowStateAt } from './deploy-window';
import { AUDIT_BUDGET_MS, AUDIT_MARK_RESERVE_MS, AUDIT_WINDOW_READ_MS } from './limits';
import { operatorsOffEvents } from './operator-accounts';
import { raiseSurely } from './raise-surely';
import { isServiceAccount, runtimeAccountOf } from './runtime-account';

export { resetRuntimeAccount } from './runtime-account';

const CF_NAME = 'securityAudit';
/** `details.by` of a change by somebody who has no login here */
const UNRESOLVED = 'unresolved';
const MAX_TEXT = 512;

/** The part of the Pub/Sub event that is read; `json` throws when the data is no JSON. */
export interface AuditMessageEvent { data: { message: { messageId: string; json: unknown } } }

/** What the entry says about the act beyond the finding. */
interface Act {
  id: string;
  at: Date;
  ip: string;
  userAgent: string;
  /** the raising stops here (ms since the epoch) */
  deadline: number;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const clip = (v: string): string => v.slice(0, MAX_TEXT);
const isInfraRule = (rule: InfraRuleId | RansomwareRuleId): rule is InfraRuleId => rule in INFRA_RULE_SCORES;

function actOf(entry: Obj, messageId: string, deadline: number): Act {
  const ms = Date.parse(str(entry['timestamp']));
  const meta = obj(obj(entry['protoPayload'])['requestMetadata']);
  const ip = str(meta['callerIp']);
  return {
    id: `audit_${hash16(str(entry['insertId']) || messageId)}`,
    at: Number.isNaN(ms) ? new Date() : new Date(ms),
    ip: isIP(ip) ? ip : '', // also `private` or `gce-internal-ip`
    userAgent: clip(str(meta['callerSuppliedUserAgent'])),
    deadline,
  };
}

/** True when an earlier delivery recorded the entry but could not raise its event; undefined when the read failed. */
async function isRaisePending(id: string): Promise<boolean | undefined> {
  try {
    const snap = await getFirestore().collection(SecurityActivityCollection).doc(id).get();
    return obj(snap.get('details'))['raiseFailed'] === 'true';
  } catch (error) {
    logger.warn(`${CF_NAME}: reading the recorded activity failed (${safeErrorCode(error)})`);
    return undefined;
  }
}

/** Method, principal and resource of the call, as every activity and event of this path carries them. */
const callDetails = (f: AuditFinding): Record<string, string> =>
  ({ method: clip(f.method), principal: clip(f.principal), resource: clip(f.resource) });

/**
 * False for a finding too weak for the automatic lock, which stops every member from writing:
 * - an IAM change whose entry does not say which binding changed (`delta: 'unknown'`). Google does not document when the delta is missing; it
 *   may be a policy saved without a change. The exception may go once a live check shows that real grants always carry it.
 * - a read of the canary bucket by our own account: a mistake of ours, or somebody who runs code in our functions.
 */
const mayLock = (f: AuditFinding): boolean => f.details['delta'] !== 'unknown' && f.details['ownAccount'] !== 'true';

/** W and C findings: one activity, and (except a C finding inside a window) one event. */
async function recordFinding(f: AuditFinding, rule: InfraRuleId | RansomwareRuleId, act: Act, ownKnown: boolean): Promise<void> {
  const infra = isInfraRule(rule);
  const type = infra ? 'infraChange' : 'ransomware';
  const window = await windowStateAt(act.at, AUDIT_WINDOW_READ_MS);
  const inWindow = window === 'deploy' || window === 'maintenance';
  const { signal: detail, ...found } = f.details; // the classifier's own signal is finer than the rule
  const details: Record<string, string> = {
    ...Object.fromEntries(Object.entries({ ...found, ...(detail ? { detail } : {}) }).map(([k, v]) => [k, clip(v)])),
    ...callDetails(f), ...(window === 'none' ? {} : { window }), signal: rule,
  };
  const who = { loginName: clip(f.principal), ip: act.ip, userAgent: act.userAgent };
  let pending = false;
  try {
    const recorded = await recordActivity(
      { type, tenants: [], at: act.at.toISOString(), functionName: CF_NAME, target: clip(f.resource), ...who, details }, act.id);
    if (!recorded) {
      const marked = await isRaisePending(act.id);
      if (marked === false) return; // a redelivery
      // mark unreadable: raise anyway, better counted once too often than lost; a C finding of a window was never raised
      if (marked === undefined && infra && inWindow) return;
      pending = true;
    }
  } catch (error) { // the alarm matters more than its record
    logger.error(`${CF_NAME}: recording ${type} failed (${safeErrorCode(error)})`);
  }
  if (!pending && infra && inWindow) return;
  await raiseSurely({
    type,
    tenants: [],
    // one event and one push per rule, principal and resource; raiseEvent hashes it, the event has no uid
    subject: f.principal || f.resource ? `${rule}:${f.principal}:${f.resource}` : `${rule}:${f.method}`,
    rules: [rule],
    score: infra ? INFRA_RULE_SCORES[rule] : RANSOMWARE_RULE_SCORES[rule],
    activityKey: act.id,
    at: act.at,
    fields: { ...who, details },
  }, { caller: CF_NAME, autoLock: !infra && window === 'none' && ownKnown && mayLock(f), deadline: act.deadline, pending });
}

/** The uid behind a principal email: '' when there is no such login, undefined when the lookup failed. */
async function uidOfPrincipal(principal: string): Promise<string | undefined> {
  if (!principal || isServiceAccount(principal)) return '';
  try {
    return (await getAuth().getUserByEmail(principal)).uid;
  } catch (error) {
    if ((error as { code?: unknown } | undefined)?.code === 'auth/user-not-found') return '';
    logger.warn(`${CF_NAME}: looking up the principal failed (${safeErrorCode(error)})`);
    return undefined;
  }
}

/** True when `principal` is the login address still stored for `uid`; undefined when the read failed. */
async function isStoredLogin(uid: string, principal: string): Promise<boolean | undefined> {
  try {
    const snap = await getFirestore().collection(UserCollection).doc(uid).get();
    return str(snap.get('loginEmail')).trim().toLowerCase() === principal.trim().toLowerCase();
  } catch (error) {
    logger.warn(`${CF_NAME}: reading the login address failed (${safeErrorCode(error)})`);
    return undefined;
  }
}

/**
 * Who changed the credential of `uid`: the uid itself (own), another uid, `unresolved` (somebody else without a login
 * here, also a service account), or undefined when a lookup failed. Own needs positive evidence: no principal in the
 * entry, the principal's login is the uid, or an email change under the address still stored for the account.
 */
async function changedBy(uid: string, principal: string, principalUid: string | undefined, emailChanged: boolean): Promise<string | undefined> {
  if (!principal) return uid;
  if (principalUid !== '') return principalUid;
  if (!emailChanged || isServiceAccount(principal)) return UNRESOLVED;
  const stored = await isStoredLogin(uid, principal);
  return stored === undefined ? undefined : stored ? uid : UNRESOLVED;
}

async function recordAccountChange(f: AuditFinding, act: Act): Promise<void> {
  const kinds = clip(f.details['kind'] ?? '');
  const emailChanged = kinds.split(',').includes('email');
  const principalUid = await uidOfPrincipal(f.principal);
  const uid = f.details['uid'] || principalUid || '';
  const by = uid ? await changedBy(uid, f.principal, principalUid, emailChanged) : principalUid;
  // a failed lookup is no evidence of somebody else: the change keeps its network and all checks
  const details = { kind: kinds, ...callDetails(f), ...(by === undefined ? { principalLookup: 'failed' } : {}) };
  if (!uid) { // nobody to judge it against: evidence only
    await recordActivity({
      type: 'credentialChange', tenants: [], at: act.at.toISOString(), functionName: CF_NAME, ip: act.ip, userAgent: act.userAgent,
      details: { ...details, source: 'audit' },
    }, act.id);
    return;
  }
  const [tenantId, pending] = await Promise.all([tenantOf(uid), isRaisePending(act.id)]);
  await recordCredentialChange({
    uid, tenantId, kind: emailChanged ? 'email' : 'password', byUid: by ?? uid, ip: act.ip, userAgent: act.userAgent,
    functionName: CF_NAME, source: 'audit', id: act.id, at: act.at, details, budgetMs: AUDIT_BUDGET_MS,
    check: {
      raise: async (input) => { await raiseSurely(input, { caller: CF_NAME, autoLock: false, deadline: act.deadline, pending: pending === true }); },
      raiseUnrecorded: true, ...(pending ? { recordedKey: act.id } : {}),
    },
  });
}

/** O1 from the log. A failed read of the operators raises nothing: the sweep asks Firebase Auth itself within 10 minutes. */
async function recordAccountsOff(f: AuditFinding, act: Act): Promise<void> {
  const pending = await isRaisePending(act.id) === true;
  const events = await operatorsOffEvents(f, { ...act, pending }, callDetails(f), CF_NAME);
  await Promise.all(events.map((e) => raiseSurely(e, { caller: CF_NAME, autoLock: false, deadline: act.deadline, pending })));
}

async function runAudit(event: AuditMessageEvent): Promise<void> {
  const deadline = Date.now() + AUDIT_BUDGET_MS - AUDIT_MARK_RESERVE_MS;
  const { json, messageId } = event.data.message;
  const entry = obj(json);
  const method = clip(str(obj(entry['protoPayload'])['methodName']));
  if (!method) {
    logger.warn(`${CF_NAME}: unreadable entry (no-method)`);
    return;
  }
  const runtimeSa = await runtimeAccountOf(CF_NAME);
  const ctx: AuditContext = {
    runtimeSa,
    trustedExporters: (process.env['SECURITY_TRUSTED_EXPORTERS'] ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    canaryBucket: (process.env['SECURITY_CANARY_BUCKET'] ?? '').trim(),
    projectId: process.env['GCLOUD_PROJECT'] ?? '',
    onError: (error) => { logger.error(`${CF_NAME}: classifying ${method} failed (${safeErrorCode(error)})`); },
  };
  if (isAuditHeartbeat(entry, ctx)) {
    await noteAuditHeartbeat(new Date());
    return;
  }
  const finding = classifyAuditEntry(entry, ctx);
  if (!finding) return; // irrelevant: no log line, most entries are
  const { rule } = finding;
  // the read of the heartbeat object is most likely our own
  const maybeHeartbeat = rule === 'canary' && finding.resource.endsWith(`/objects/${AUDIT_HEARTBEAT_OBJECT}`);
  if (!runtimeSa && (rule === 'secretChange' || rule === 'credentialChange' || maybeHeartbeat)) {
    logger.warn(`${CF_NAME}: ${rule} of ${method} not judged (own-account-unknown)`);
    return;
  }
  const act = actOf(entry, messageId, deadline);
  if (rule === 'credentialChange') await recordAccountChange(finding, act);
  else if (rule === 'accountOff') await recordAccountsOff(finding, act);
  else await recordFinding(finding, rule, act, !!runtimeSa);
}

/** Judges one message. Resolves within AUDIT_BUDGET_MS and never throws. */
export async function handleAuditMessage(event: AuditMessageEvent): Promise<void> {
  const work = runAudit(event).then(
    () => true,
    (error: unknown) => { logger.error(`${CF_NAME}: failed (${safeErrorCode(error)})`); return true; },
  );
  if (await withinBudget(work, AUDIT_BUDGET_MS) === undefined) logger.error(`${CF_NAME}: not done within ${AUDIT_BUDGET_MS} ms`);
}

export const securityAudit = onMessagePublished(
  { topic: 'security-audit', region: 'europe-west6', retry: false },
  (event) => handleAuditMessage(event),
);
