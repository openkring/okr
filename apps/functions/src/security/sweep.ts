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
import { SecurityCountersCollection, UserCollection } from '@okr/shared-models';
import { errorCode, safeErrorCode } from '../_shared/error-code';
import { recordActivity } from './activity';
import { readPasswordSignIns } from './auth-log';
import type { AuthLogEntry } from './auth-log';
import { claimedCounts, COUNTER_LIMITS, minuteIso, readCounters } from './counters';
import type { CounterDoc, CounterGroup, CounterKind } from './counters';
import { sendAuditHeartbeat } from './audit-heartbeat';
import { checkDenials } from './denial-sweep';
import { dedupeKeyOf } from './events';
import { EMPTY_GEO } from './geo';
import { networkOf } from './network-of';
import { checkOperatorAccounts } from './operator-accounts';
import { HEALTH_DOC_ID } from './operator-push';
import { raiseAndNotify } from './raise-and-notify';
import { checkBaselines } from './baselines';
import { checkRejectedRate } from './rejected-rate';
import { checkSignIns } from './sign-in-check';
import { forEachInTime, geoCache, isFromOurServer, reportTruncated, SWEEP_NAME, withClaim } from './sweep-step';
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
/** Of that, the project baselines and the pickup of failed raises (baselines.ts). */
const BASELINES_BUDGET_MS = 30_000;
/** Of that, the denials step (D2–D6, denial-sweep.ts). */
const DENIALS_BUDGET_MS = 30_000;
/** Of that, the operators' own accounts (operator-accounts.ts): one query and one request. */
const OPERATORS_BUDGET_MS = 10_000;
/** the longest rule window (1 h) plus one interval */
const WINDOW_MS = 70 * 60_000;
/** counter input is attacker-driven: more attempts than this per minute add nothing to a finding */
const MAX_PER_MINUTE = 1000;
/** Samples made of one counter group at most. A sample takes at most 170 B in the burst rules (two objects, its
 *  places in lists and groups): 3 x 100 000 = 51 MB. With the counter docs (190 MB, COUNTER_LIMITS), the log entries
 *  and geo databases (40 MB) and the process itself (about 150 MB) the sweep stays below 450 of its 512 MiB. */
export const MAX_SAMPLES = 100_000;
/** group → its name in the health doc */
const COUNTER_GROUPS: Readonly<Record<CounterGroup, string>> = { known: 'countersKnown', ip: 'countersIp', unknown: 'countersUnknown' };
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

/** One sample per counted attempt since `sinceMs`, dated at its minute, the newest `max` of them; the unknown names of an ip doc go to the first samples. */
function counterSamples(doc: CounterDoc, sinceMs: number, max: number): AttemptSample[] {
  const times: string[] = []; // newest first
  for (const minute of Object.keys(doc.m).sort().reverse()) {
    const at = minuteIso(doc.hour, minute);
    if (!(Date.parse(at) >= sinceMs)) continue; // also skips a malformed time
    for (let i = 0; i < Math.min(doc.m[minute], MAX_PER_MINUTE) && times.length < max; i++) times.push(at);
  }
  const names = doc.by === 'ip' ? doc.unknownNames : [];
  return times.reverse().map((at, i) => ({
    at,
    kind: doc.kind,
    source: 'callable',
    account: doc.by === 'account' ? doc.subject : names[i] ?? '',
    known: doc.by === 'account' && doc.known === true,
    ip: doc.by === 'ip' ? doc.subject : '',
  }));
}

/**
 * The samples of one counter group. When they are more than MAX_SAMPLES, every doc keeps the same share, its newest
 * ones: no flood pushes another account or address out, and a share holds more than any burst rule needs. Pure.
 */
export function groupSamples(docs: readonly CounterDoc[], sinceMs: number): { samples: AttemptSample[]; shortened: boolean } {
  const total = docs.reduce((n, doc) => n + Object.entries(doc.m).reduce(
    (sum, [minute, count]) => (Date.parse(minuteIso(doc.hour, minute)) >= sinceMs ? sum + Math.min(count, MAX_PER_MINUTE) : sum), 0), 0);
  const shortened = total > MAX_SAMPLES;
  const share = shortened ? Math.floor(MAX_SAMPLES / docs.length) : Infinity;
  return { samples: docs.flatMap((doc) => counterSamples(doc, sinceMs, share)), shortened };
}

/** The account of a counter doc. An unknown login name is stored as `tenant:name`, an unknown email as it is. */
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

const minuteOf = (iso: string): string => iso.slice(0, 16); // yyyy-MM-ddTHH:mm, UTC

/** How many failed logins our own callables counted per `uid|minute`, for a known account. */
function ownFailures(samples: readonly AttemptSample[]): Map<string, number> {
  const own = new Map<string, number>();
  for (const s of samples) {
    if (s.source !== 'callable' || s.kind !== 'loginFailed' || !s.known || s.account === '') continue;
    const key = `${s.account}|${minuteOf(s.at)}`;
    own.set(key, (own.get(key) ?? 0) + 1);
  }
  return own;
}

/**
 * The network to count a failed log entry by, as the counters do; '' when it is the address of our own server.
 * The proxied flag is set by the caller, so it counts only with proof: our callable counted a failed login of
 * the same account in the minute of the entry or the next one (it counts after the failure). That count already
 * holds the client's real address. Each count excuses one entry only, and is used up by it; without the proof
 * the entry counts by its own address like any other.
 */
async function countedIp(entry: AuthLogEntry, uid: string, own: Map<string, number>, geoOf: GeoOf): Promise<string> {
  if (uid === '' || !entry.proxied || !entry.ip) return networkOf(entry.ip);
  const at = Date.parse(entry.at);
  if (Number.isNaN(at)) return networkOf(entry.ip);
  const key = [0, 60_000].map((d) => `${uid}|${minuteOf(new Date(at + d).toISOString())}`).find((k) => (own.get(k) ?? 0) > 0);
  if (key === undefined || !isFromOurServer(entry, await geoOf(entry.ip))) return networkOf(entry.ip);
  own.set(key, (own.get(key) ?? 0) - 1);
  return '';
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
    await raiseAndNotify({
      type: f.type, tenants, subject: f.subject, rules: [f.rule], score: f.score, activityKey, fields, count: f.count, at: new Date(f.lastAt),
    });
  });
}

/** The counter docs of one group, [] when they cannot be read: the other groups and the log are still evaluated. */
async function readGroup(group: CounterGroup, since: Date, report: SweepContext['report'], errors: unknown[]): Promise<CounterDoc[]> {
  try {
    const { docs, truncated } = await readCounters(group, since.toISOString());
    if (truncated) reportTruncated(report, COUNTER_GROUPS[group], COUNTER_LIMITS[group]);
    return docs;
  } catch (error) {
    logger.error(`${SWEEP_NAME}: reading ${COUNTER_GROUPS[group]} failed (${safeErrorCode(error)})`);
    errors.push(error);
    return [];
  }
}

async function sweepBursts({ now, entries, deadline, report }: SweepContext): Promise<void> {
  const since = sinceOf(now);
  const geoOf = geoCache();
  const errors: unknown[] = [];
  const samples: AttemptSample[] = [];
  const accounts = new Map<string, Account>();
  const remember = (subject: string, account: Account): void => {
    if (!accounts.get(subject)?.loginName) accounts.set(subject, account); // a later doc without a name must not clear it
  };

  const groups = Object.keys(COUNTER_GROUPS) as CounterGroup[];
  const docsOfGroups = await Promise.all(groups.map((group) => readGroup(group, since, report, errors)));
  docsOfGroups.forEach((docs, i) => {
    const counted = groupSamples(docs, since.getTime());
    if (counted.shortened) report(COUNTER_GROUPS[groups[i]], 'shortened');
    for (const s of counted.samples) samples.push(s);
    for (const doc of docs) if (doc.by === 'account') remember(doc.subject, counterAccount(doc));
  });

  const failed = entries.filter((e) => e.outcome === 'failed');
  const { uids, checked, errors: lookupErrors } = await resolveEmails([...new Set(failed.map((e) => e.email))]);
  errors.push(...lookupErrors);
  const own = ownFailures(samples);
  for (const e of failed) {
    const uid = uids.get(e.email) ?? '';
    const account = uid || e.email;
    // an email that was not checked counts as known: it must not look like an unknown name
    samples.push({
      at: e.at, kind: 'loginFailed', source: e.proxied ? 'proxied' : 'log', account, known: uid !== '' || !checked.has(e.email), ip: await countedIp(e, uid, own, geoOf),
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
  { name: 'heartbeat', run: sendAuditHeartbeat }, // limits itself
  { name: 'operators', run: checkOperatorAccounts, budgetMs: OPERATORS_BUDGET_MS },
  { name: 'signIns', run: checkSignIns, budgetMs: SIGN_IN_BUDGET_MS },
  { name: 'rejectedRate', run: checkRejectedRate, budgetMs: REJECTED_BUDGET_MS },
  { name: 'baselines', run: checkBaselines, budgetMs: BASELINES_BUDGET_MS },
  { name: 'bursts', run: sweepBursts },
  { name: 'denials', run: checkDenials, budgetMs: DENIALS_BUDGET_MS },
];

async function writeHealth(now: Date, sweepError: string, truncated: boolean): Promise<void> {
  try {
    await getFirestore().collection(SecurityCountersCollection).doc(HEALTH_DOC_ID).set(
      { sweepAt: now.toISOString(), sweepError, ...(truncated ? { truncatedAt: now.toISOString() } : {}) }, { merge: true });
  } catch (error) {
    logger.error(`${SWEEP_NAME}: health not written (${safeErrorCode(error)})`);
  }
}

interface LogRead {
  entries: AuthLogEntry[];
  truncated: boolean;
  /** the code of a failed read */
  failure?: string;
}

/** Reads one log, without entries when that fails. */
async function readLog(name: string, since: Date, successesOnly: boolean): Promise<LogRead> {
  try {
    return await readPasswordSignIns(since, { successesOnly });
  } catch (error) {
    // auth-log's own messages carry the HTTP status and no personal data
    logger.error(`${SWEEP_NAME}: reading ${name} failed (${errorCode(error)})`);
    return { entries: [], truncated: false, failure: safeErrorCode(error) };
  }
}

/** One sweep. Never throws: what failed is logged and named in `sweepError` of the health doc. */
export async function runSecuritySweep(now: Date): Promise<void> {
  const deadline = Date.now() + RAISE_BUDGET_MS;
  const failures: string[] = [];
  let truncated = false;
  const report: SweepContext['report'] = (name, what) => {
    failures.push(`${name}: ${what}`);
    truncated ||= what === 'truncated';
  };
  const [all, successes] = await Promise.all([readLog('authLog', sinceOf(now), false), readLog('signInLog', sinceOf(now), true)]);
  for (const [name, read] of [['authLog', all], ['signInLog', successes]] as const) {
    if (read.truncated) reportTruncated(report, name, read.entries.length);
    if (read.failure !== undefined) failures.push(`${name}: ${read.failure}`);
  }
  for (const step of SWEEP_STEPS) {
    try {
      await step.run({
        now, entries: all.entries, signIns: successes.entries, deadline: Math.min(deadline, Date.now() + (step.budgetMs ?? Infinity)), report,
      });
    } catch (error) {
      logger.error(`${SWEEP_NAME}: step ${step.name} failed (${safeErrorCode(error)})`);
      failures.push(`${step.name}: ${safeErrorCode(error)}`);
    }
  }
  await writeHealth(now, failures.join('; '), truncated);
}

export const securitySweep = onSchedule(
  { schedule: 'every 10 minutes', region: 'europe-west6', timeZone: 'Europe/Zurich', memory: '512MiB', timeoutSeconds: TIMEOUT_SECONDS, maxInstances: 1 },
  () => runSecuritySweep(new Date()),
);
