// The scheduled sweep of the security event detection (spec 1.228 §5, rules A1-A3): every 10 minutes
// it reads the password sign-ins from the Identity Platform log and the attempt counters of the last
// 70 minutes, checks the sign-ins no app session covered (sign-in-check.ts), evaluates the burst rules
// and raises one event per finding.
//
// - A finding is raised again only when its count grew (claimFinding).
// - Raising stops at a deadline before the function timeout; the next run continues.
// - Every step runs, whatever failed before it; the outcome goes to the health doc.
// - Logs and health carry error codes only, never an email, login name, uid or IP.
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { evaluateBursts } from '@okr/security-event-util';
import type { AttemptSample, BurstFinding } from '@okr/security-event-util';
import { SecurityCountersCollection, SecurityEventCollection, UserCollection } from '@okr/shared-models';
import type { SecurityEventModel } from '@okr/shared-models';
import { errorCode, safeErrorCode } from '../_shared/error-code';
import { recordActivity } from './activity';
import { readPasswordSignIns } from './auth-log';
import type { AuthLogEntry } from './auth-log';
import { claimedCounts, minuteIso, readCounters } from './counters';
import type { CounterDoc, CounterKind } from './counters';
import { dedupeKeyOf, raiseEvent } from './events';
import { EMPTY_GEO } from './geo';
import { HEALTH_DOC_ID, notifyOperators } from './operator-push';
import { checkRejectedRate } from './rejected-rate';
import { checkSignIns } from './sign-in-check';
import { forEachInTime, geoCache, isFromOurServer, SWEEP_NAME, withClaim } from './sweep-step';
import type { GeoOf, SweepContext } from './sweep-step';

export type { SweepContext };

const TIMEOUT_SECONDS = 120;
/** Raising stops this long after the start: a timeout would kill the run between claim and event, before
 *  the health doc is written. The 45 s left are for the finding in progress, later steps and the health doc. */
const RAISE_BUDGET_MS = 75_000;
/** Of that, the sign-in check gets at most this much: a flood of sign-ins must not keep the bursts from being raised. */
const SIGN_IN_BUDGET_MS = 25_000;
/** Of that, the rejected-requests check: two cheap requests, a login flood must not keep it from running. */
const REJECTED_BUDGET_MS = 10_000;
/** the longest rule window (1 h) plus one interval */
const WINDOW_MS = 70 * 60_000;
/** counter input is attacker-driven: more attempts than this per minute add nothing to a finding */
const MAX_PER_MINUTE = 1000;
const MAX_EMAILS = 500;
const EMAILS_PER_CALL = 100;
/** what the Admin SDK accepts as an email; one address it refuses would fail the whole call */
const SDK_EMAIL = /^[^@]+@[^@]+$/;

/** What the event says about the account behind a sample. */
interface Account {
  /** '' for an unknown name, or an email that could not be checked */
  uid: string;
  loginName: string;
}

const sinceOf = (now: Date): Date => new Date(now.getTime() - WINDOW_MS);

/*-------------------------------- samples --------------------------------*/

/** One sample per counted attempt, dated at its minute; the unknown names of an ip doc go to its first samples. */
function counterSamples(doc: CounterDoc, sinceMs: number): AttemptSample[] {
  const names = doc.by === 'ip' ? doc.unknownNames : [];
  const samples: AttemptSample[] = [];
  for (const minute of Object.keys(doc.m).sort()) {
    const at = minuteIso(doc.hour, minute);
    if (!(Date.parse(at) >= sinceMs)) continue; // also skips a malformed time
    for (let i = 0; i < Math.min(doc.m[minute], MAX_PER_MINUTE); i++) {
      samples.push({
        at,
        kind: doc.kind,
        source: 'callable',
        account: doc.by === 'account' ? doc.subject : names[samples.length] ?? '',
        known: doc.by === 'account' && doc.known === true,
        ip: doc.by === 'ip' ? doc.subject : '',
      });
    }
  }
  return samples;
}

/** The account of a counter doc. An unknown one is stored as `tenant:name`. */
function counterAccount(doc: CounterDoc): Account {
  return doc.known
    ? { uid: doc.subject, loginName: doc.loginName }
    : { uid: '', loginName: doc.loginName || doc.subject.slice(doc.subject.indexOf(':') + 1) };
}

interface Resolved {
  /** email → uid */
  uids: Map<string, string>;
  /** emails that were looked up: without a uid they are unknown names */
  checked: Set<string>;
  errors: unknown[];
}

async function resolveEmails(emails: string[]): Promise<Resolved> {
  const out: Resolved = { uids: new Map(), checked: new Set(), errors: [] };
  const candidates = emails.filter((e) => SDK_EMAIL.test(e)).slice(0, MAX_EMAILS);
  for (let i = 0; i < candidates.length; i += EMAILS_PER_CALL) {
    const chunk = candidates.slice(i, i + EMAILS_PER_CALL);
    try {
      const { users } = await getAuth().getUsers(chunk.map((email) => ({ email })));
      for (const u of users) if (u.email) out.uids.set(u.email.toLowerCase(), u.uid);
      for (const email of chunk) out.checked.add(email);
    } catch (error) {
      logger.error(`${SWEEP_NAME}: account lookup failed (${safeErrorCode(error)})`);
      out.errors.push(error);
    }
  }
  return out;
}

/** The IP to count an entry by; '' when it is (or may be) the address of our own server. */
async function countedIp(entry: AuthLogEntry, geoOf: GeoOf): Promise<string> {
  if (!entry.proxied || !entry.ip) return entry.ip;
  return isFromOurServer(entry, await geoOf(entry.ip)) ? '' : entry.ip;
}

/*-------------------------------- bursts --------------------------------*/

const kindOf = (f: BurstFinding): CounterKind => (f.type === 'resetBurst' ? 'resetRequested' : 'loginFailed');

const ipKeyOf = (kind: CounterKind, account: string): string => `${kind}|${account}`;

/** Kind and account → IP of the newest attempt that has one. */
function newestIps(samples: readonly AttemptSample[]): Map<string, string> {
  const newest = new Map<string, AttemptSample>();
  for (const s of samples) {
    if (!s.account || !s.ip) continue;
    const key = ipKeyOf(s.kind, s.account);
    const prev = newest.get(key);
    if (!prev || s.at > prev.at) newest.set(key, s);
  }
  return new Map([...newest].map(([key, s]) => [key, s.ip]));
}

/** In the order of their turns. */
const GROUPS = ['uid', 'ip', 'unknown'] as const;

interface Raisable {
  group: (typeof GROUPS)[number];
  count: number;
  /** count it was claimed with before; undefined = never */
  claimed: number | undefined;
}

/**
 * The order of raising, for when time runs out. Pure. Findings claimed with their count are dropped,
 * new ones come before those whose count grew. In both parts the groups take turns, so an attacker
 * who fills one group (rotating IPs is cheap) cannot keep the others from being raised.
 */
export function raisingOrder<T extends Raisable>(items: readonly T[]): T[] {
  const takeTurns = (part: readonly T[]): T[] => {
    const queues = GROUPS.map((group) => part.filter((i) => i.group === group));
    const rounds = Math.max(...queues.map((q) => q.length));
    return Array.from({ length: rounds }, (_, round) => queues.flatMap((q) => q.slice(round, round + 1))).flat();
  };
  return [
    ...takeTurns(items.filter((i) => i.claimed === undefined)),
    ...takeTurns(items.filter((i) => i.claimed !== undefined && i.claimed < i.count)),
  ];
}

const claimKeyOf = (f: BurstFinding): string => dedupeKeyOf(f.subject, f.type, new Date(f.lastAt));

/** Records, raises and pushes one finding, unless it was raised before with the same count. */
async function raiseFinding(f: BurstFinding, account: Account | undefined, ip: string, geoOf: GeoOf): Promise<void> {
  await withClaim(claimKeyOf(f), f.count, async () => {
    const db = getFirestore();
    const uid = account?.uid ?? '';
    const user = uid ? (await db.collection(UserCollection).doc(uid).get()).data() : undefined;
    const tenants = (user?.['tenants'] as string[] | undefined) ?? [];
    const geo = ip ? await geoOf(ip) : EMPTY_GEO;
    const fields = {
      uid,
      personKey: String(user?.['personKey'] ?? ''),
      loginName: String(user?.['loginEmail'] ?? '') || (account?.loginName ?? ''),
      ip,
      country: geo.country,
      asn: geo.asn,
      asnOrg: geo.asnOrg,
    };
    const activityKey = await recordActivity({
      ...fields,
      type: kindOf(f),
      tenants,
      at: f.lastAt,
      functionName: SWEEP_NAME,
      details: { count: String(f.count), rule: f.rule, by: f.by },
    });
    const { eventKey } = await raiseEvent({
      type: f.type, tenants, subject: f.subject, rules: [f.rule], score: f.score, activityKey, fields, count: f.count, at: new Date(f.lastAt),
    });
    const event = await db.collection(SecurityEventCollection).doc(eventKey).get();
    if (event.exists) await notifyOperators({ ...(event.data() as SecurityEventModel), okey: eventKey });
  });
}

async function sweepBursts({ now, entries, deadline }: SweepContext): Promise<void> {
  const since = sinceOf(now);
  const geoOf = geoCache();
  const samples: AttemptSample[] = [];
  const accounts = new Map<string, Account>();
  const remember = (subject: string, account: Account): void => {
    if (!accounts.get(subject)?.loginName) accounts.set(subject, account); // a later doc without a name must not clear it
  };

  for (const doc of await readCounters(since.toISOString())) {
    for (const s of counterSamples(doc, since.getTime())) samples.push(s);
    if (doc.by === 'account') remember(doc.subject, counterAccount(doc));
  }

  const failed = entries.filter((e) => e.outcome === 'failed');
  const { uids, checked, errors } = await resolveEmails([...new Set(failed.map((e) => e.email))]);
  for (const e of failed) {
    const uid = uids.get(e.email) ?? '';
    const account = uid || e.email;
    // an email that was not checked counts as known: it must not look like an unknown name
    samples.push({
      at: e.at, kind: 'loginFailed', source: e.proxied ? 'proxied' : 'log', account, known: uid !== '' || !checked.has(e.email), ip: await countedIp(e, geoOf),
    });
    remember(account, { uid, loginName: e.email });
  }

  const newestIp = newestIps(samples);
  const findings = evaluateBursts(samples)
    .filter((f) => f.by === 'ip' || accounts.has(f.subject)); // else the name hash of an ip doc, not an account
  let claims = new Map<string, number>();
  try {
    claims = await claimedCounts(findings.map(claimKeyOf));
  } catch (error) { // raise them all: claimFinding still refuses what was raised before
    logger.error(`${SWEEP_NAME}: reading the claims failed (${safeErrorCode(error)})`);
    errors.push(error);
  }
  const pending = raisingOrder(findings.map((f) => {
    const account = f.by === 'account' ? accounts.get(f.subject) : undefined;
    const group = f.by === 'ip' ? 'ip' : account?.uid ? 'uid' : 'unknown';
    return { f, account, group, count: f.count, claimed: claims.get(claimKeyOf(f)) } as const;
  }));
  errors.push(...await forEachInTime(pending, deadline, 'raising a finding', ({ f, account }) =>
    raiseFinding(f, account, f.by === 'ip' ? f.subject : newestIp.get(ipKeyOf(kindOf(f), f.subject)) ?? '', geoOf)));
  if (errors.length) throw errors[0];
}

/*-------------------------------- the run --------------------------------*/

/** Run one after the other; a failing step does not stop the next. `budgetMs` limits a step below the time left of the run. */
export const SWEEP_STEPS: { name: string; run: (ctx: SweepContext) => Promise<void>; budgetMs?: number }[] = [
  { name: 'signIns', run: checkSignIns, budgetMs: SIGN_IN_BUDGET_MS },
  { name: 'rejectedRate', run: checkRejectedRate, budgetMs: REJECTED_BUDGET_MS },
  { name: 'bursts', run: sweepBursts },
];

async function writeHealth(now: Date, sweepError: string): Promise<void> {
  try {
    await getFirestore().collection(SecurityCountersCollection).doc(HEALTH_DOC_ID).set({ sweepAt: now.toISOString(), sweepError }, { merge: true });
  } catch (error) {
    logger.error(`${SWEEP_NAME}: health not written (${safeErrorCode(error)})`);
  }
}

/** Reads one log, [] when that fails; what went wrong is added to `failures` under `name`. */
async function readLog(name: string, since: Date, successesOnly: boolean, failures: string[]): Promise<AuthLogEntry[]> {
  try {
    const { entries, truncated } = await readPasswordSignIns(since, { successesOnly });
    if (truncated) {
      logger.warn(`${SWEEP_NAME}: ${name} truncated, only the newest ${entries.length} entries are evaluated`);
      failures.push(`${name}: truncated`);
    }
    return entries;
  } catch (error) {
    // auth-log's own messages carry the HTTP status and no personal data
    logger.error(`${SWEEP_NAME}: reading ${name} failed (${errorCode(error)})`);
    failures.push(`${name}: ${safeErrorCode(error)}`);
    return [];
  }
}

/** One sweep. Never throws: what failed is logged and named in `sweepError` of the health doc. */
export async function runSecuritySweep(now: Date): Promise<void> {
  const deadline = Date.now() + RAISE_BUDGET_MS;
  const logFailures: string[] = [];
  const signInFailures: string[] = [];
  const [entries, signIns] = await Promise.all([
    readLog('authLog', sinceOf(now), false, logFailures),
    readLog('signInLog', sinceOf(now), true, signInFailures),
  ]);
  const failures = [...logFailures, ...signInFailures]; // in a fixed order, whichever read ended first
  for (const step of SWEEP_STEPS) {
    try {
      await step.run({ now, entries, signIns, deadline: Math.min(deadline, Date.now() + (step.budgetMs ?? Infinity)) });
    } catch (error) {
      logger.error(`${SWEEP_NAME}: step ${step.name} failed (${safeErrorCode(error)})`);
      failures.push(`${step.name}: ${safeErrorCode(error)}`);
    }
  }
  await writeHealth(now, failures.join('; '));
}

export const securitySweep = onSchedule(
  { schedule: 'every 10 minutes', region: 'europe-west6', timeZone: 'Europe/Zurich', memory: '512MiB', timeoutSeconds: TIMEOUT_SECONDS, maxInstances: 1 },
  () => runSecuritySweep(new Date()),
);
