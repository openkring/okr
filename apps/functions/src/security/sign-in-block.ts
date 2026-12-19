// Refusing the sign-in of an admin or privileged user from a country that is not allowed (spec 1.228, Plan F). Off unless the
// tenant has opted in (`app-config/{tenant}.security.blockForeignSignIn`).
//
// Firebase calls no blocking function for a custom token, so every function of ours that hands one out for a sign-in asks here:
// the passkey login, redeemTenantHandoff and redeemFileSyncLoginCode with isSignInBlocked; loginWithLoginId decides and records
// apart, because its answer must not tell whether the password was right. Not asked: a step-up (the person is signed
// in already) and impersonation (an admin's own session).
//
// `security` decides who gets in, so only the operator may write it: firestore.rules refuses it to a tenant admin.
//
// Fails open: whatever is unknown, fails or takes too long lets the sign-in pass. Logs carry no uid, address or name.
import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { isBlockableRole, shouldBlockSignIn } from '@okr/security-event-util';
import { AppConfigCollection, UserCollection } from '@okr/shared-models';
import type { Roles, SecurityConfig } from '@okr/shared-models';
import { safeErrorCode } from '../_shared/error-code';
import { recordActivity } from './activity';
import { boundedGeo, withinBudget } from './activity-check';
import type { Geo } from './geo';
import { permitsOf } from './known-networks';
import { raiseAndNotify } from './raise-and-notify';
import { allowedCountriesIn } from './session-signals';

/** a sign-in waits at most this long for the decision; isSignInBlocked for the decision and the event together */
const MAX_MS = 3_000;
/** the event may take this much; it never changes the answer */
export const BLOCK_RECORD_MS = 1_000;
const SCORE = 60;

export interface SignInToCheck {
  uid: string;
  ip: string;
  userAgent: string;
  /** how the person signs in: `loginId`, `passkey`, `handoff`, `fileSync`, `password` */
  method: string;
  /** the data of `users/{uid}` when the caller has read it already */
  user?: Record<string, unknown>;
}

/** A sign-in to refuse, with what the event needs. */
export interface Blocked { tenants: string[]; user: Record<string, unknown>; geo: Geo; at: Date }

/** What there is to block, or undefined. One read (the config) for a tenant that has not opted in, none for a user without the roles. */
async function findBlocked(s: SignInToCheck): Promise<Blocked | undefined> {
  const db = getFirestore();
  const user = s.user ?? (await db.collection(UserCollection).doc(s.uid).get()).data();
  if (!user) {
    logger.warn('sign-in block: the user is unknown, the sign-in passes');
    return undefined;
  }
  const roles = user['roles'] as Roles | undefined;
  const tenants = (user['tenants'] as string[] | undefined) ?? [];
  if (!isBlockableRole(roles) || !tenants[0]) return undefined;
  const config = await db.collection(AppConfigCollection).doc(tenants[0]).get();
  const security = config.get('security') as SecurityConfig | undefined;
  if (security?.blockForeignSignIn !== true) return undefined;

  const at = new Date();
  const now = at.toISOString();
  const [geo, permits] = await Promise.all([boundedGeo(s.ip, MAX_MS), permitsOf(s.uid, now)]);
  if (!geo.country) logger.warn('sign-in block: the country is unknown, the sign-in passes');
  const blocked = shouldBlockSignIn({ optedIn: true, roles, country: geo.country, allowedCountries: allowedCountriesIn(security), permits, now });
  return blocked ? { tenants, user, geo, at } : undefined;
}

async function writeBlocked(s: SignInToCheck, { tenants, user, geo, at }: Blocked): Promise<void> {
  const who = {
    uid: s.uid, personKey: String(user['personKey'] ?? ''), loginName: String(user['loginEmail'] ?? ''),
    ip: s.ip, ...geo, userAgent: s.userAgent.slice(0, 512),
  };
  try {
    const activityKey = await recordActivity({ type: 'blockedSignIn', tenants, at: at.toISOString(), authMethod: s.method, functionName: 'isSignInBlocked', ...who })
      .catch((error: unknown) => {
        logger.warn(`sign-in block: the attempt was not recorded (${safeErrorCode(error)})`);
        return '';
      });
    await raiseAndNotify({
      type: 'blockedSignIn', tenants, subject: `${s.uid}|${geo.country}`, rules: ['foreign'], score: SCORE, activityKey, at,
      fields: { ...who, details: { method: s.method } },
    });
  } catch (error) {
    logger.error(`sign-in block: the event was not raised (${safeErrorCode(error)})`);
  }
}

/** The sign-in to refuse, or undefined when it may pass, also on any doubt. Writes nothing, never throws, takes at most 3 s. */
export async function decideSignInBlock(s: SignInToCheck): Promise<Blocked | undefined> {
  const decision = findBlocked(s).then((blocked) => ({ blocked }), (error: unknown) => {
    logger.warn(`sign-in block: the check failed, the sign-in passes (${safeErrorCode(error)})`);
    return { blocked: undefined };
  });
  const decided = await withinBudget(decision, MAX_MS);
  if (!decided) logger.warn(`sign-in block: not decided within ${MAX_MS} ms, the sign-in passes`);
  return decided?.blocked;
}

/**
 * Records the attempt and raises `blockedSignIn`, one event per user, country and hour. The activity also tells the sweep that this
 * sign-in is settled (sign-in-check.ts). Only for a person who has proved who they are. Never throws, waits at most `ms`.
 */
export async function recordBlocked(s: SignInToCheck, blocked: Blocked, ms = BLOCK_RECORD_MS): Promise<void> {
  const done = await withinBudget(writeBlocked(s, blocked).then(() => true), ms);
  if (!done) logger.warn(`sign-in block: the event was not recorded within ${ms} ms and may be missing`);
  logger.info(`sign-in block: a sign-in was refused (${s.method})`);
}

/**
 * True when this sign-in must be refused; the event `blockedSignIn` is raised then. Ask only after the person has proved who they are
 * and before a token is made. Never throws, takes at most 3 s, and is false on any doubt.
 */
export async function isSignInBlocked(s: SignInToCheck): Promise<boolean> {
  const started = Date.now();
  const blocked = await decideSignInBlock(s);
  if (!blocked) return false;
  await recordBlocked(s, blocked, Math.min(BLOCK_RECORD_MS, MAX_MS - (Date.now() - started)));
  return true;
}
