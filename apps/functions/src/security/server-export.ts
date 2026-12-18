// Server-side exports (spec 1.228 §4.4, «Server side (reliable)»): functions that hand out bulk or personal
// data log the export themselves, with the same decision as the logActivity callable (`exportDecision`).
//
// A repeating export (CardDAV sync, calendar feed poll) passes `onceKey`: the activity id is then
// `<onceKey>_<network>_<yyyyMMddHH>` (network = ASN, else country, else `noasn`; UTC hour), so each network
// is recorded and judged once per hour (a new network in the same hour is judged on its own, E5). A repeat
// in the bucket (or a first call that lost the create race) adds its rows to the claimed doc.
//
// E1 across buckets: every pii server export adds its rows to a per-user, per-UTC-hour counter
// (`security-counters/exportRows_<hash16(uid)>_<yyyyMMddHH>`, beside logActivity's call cap) in a transaction.
// The counter total goes into every decision (`hourRows`), and a repeat is judged again exactly when its
// increment takes the total over EXPORT_BURST_ROWS (before < threshold <= after) — atomic, and immune to a
// flood of other activities that would cut the loaded activity list. logActivity's client exports do not
// increment it (they still count through the summed past activities of the normal decision).
// A repeating export raises only when a rule fires (a plain poll is recorded, not raised).
// The hour is UTC (not Zurich) — it only buckets repeats, nothing reads it as a time.
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { EXPORT_BURST_ROWS } from '@okr/security-event-util';
import { SecurityActivityCollection, SecurityCountersCollection } from '@okr/shared-models';
import { safeErrorCode } from '../_shared/error-code';
import { isImpersonated } from '../_shared/impersonation';
import { ACTIVITY_CHECK_BUDGET_MS, boundedGeo, checkActivity } from './activity-check';
import type { ActorContext, CheckedActivity, Decide } from './activity-check';
import { utcHourOf } from './events';
import { exportDecision } from './export-decision';
import { hash16 } from './counters';
import { clientIpOf } from './geo';
import type { Geo } from './geo';
import { loadKnownNetworks } from './known-networks';

export interface ServerExport {
  uid: string;
  /** the actor's app tenant; an empty one is stored as `system` (securityTenants) */
  tenantId: string;
  kind: 'vcard' | 'pdf' | 'carddav' | 'ics' | 'csv';
  feature: string;
  pii: boolean;
  rows: number;
  ip: string;
  userAgent: string;
  impersonatedBy?: string;
  functionName: string;
  /** set for repeating exports: at most one activity per key and UTC hour */
  onceKey?: string;
}

/** The parts of an HTTP request (a callable's `rawRequest`, an onRequest `req`) the export log reads. */
export interface ExportRequest { headers: Record<string, string | string[] | undefined>; ip?: string }

/** Client IP (clientIpOf) and user agent of a request. Never throws. */
export function originOf(raw: ExportRequest | undefined): { ip: string; userAgent: string } {
  try {
    const ua = raw?.headers['user-agent'];
    return { ip: raw ? clientIpOf(raw) : 'unknown', userAgent: (Array.isArray(ua) ? ua[0] : ua) ?? '' };
  } catch {
    return { ip: 'unknown', userAgent: '' };
  }
}

/** The impersonating admin's uid of a callable's auth token (isImpersonated), else undefined. */
export function impersonatorOf(token: object | undefined): string | undefined {
  const t = token as { impersonatedBy?: unknown } | undefined;
  return isImpersonated(t) ? String(t?.impersonatedBy).slice(0, 128) : undefined;
}

const NO_NETWORKS = { asns: [] as number[], devices: [] as string[] };

/**
 * E5: the sync comes from an ASN the user's known networks do not hold, and they hold at least one.
 * Only the ASN is compared: the known device fingerprints are `browser|os|platform` reported by the app,
 * which a CardDAV client (Apple Contacts, DAVx⁵) never matches. An unknown ASN (0) is not new.
 */
const isNewNetwork = (ctx: ActorContext, known: { asns: number[] }): boolean =>
  known.asns.length > 0 && ctx.asn > 0 && !known.asns.includes(ctx.asn);

/**
 * Adds `rows` to the claimed activity `id` (details.rows, a string). Returns the totals before and after, or
 * undefined when the claim does not exist yet (the first export of the bucket).
 */
async function addToClaim(id: string, rows: number): Promise<{ before: number; after: number } | undefined> {
  const db = getFirestore();
  const ref = db.collection(SecurityActivityCollection).doc(id);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return undefined;
    const details = (snap.get('details') ?? {}) as Record<string, string>;
    const before = Number(details['rows']) || 0;
    const after = before + rows;
    tx.update(ref, { details: { ...details, rows: String(after) } });
    return { before, after };
  });
}

/** the counter docs expire like logActivity's cap counter */
const COUNTER_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** Adds `rows` to the user's pii rows of the UTC hour of `now`; the totals before and after, atomically. */
async function addPiiRows(uid: string, rows: number, now: Date): Promise<{ before: number; after: number }> {
  const db = getFirestore();
  const hour = utcHourOf(now);
  const ref = db.collection(SecurityCountersCollection).doc(`exportRows_${hash16(uid)}_${hour}`);
  return db.runTransaction(async (tx) => {
    const prev = (await tx.get(ref)).get('rows');
    const before = typeof prev === 'number' ? prev : 0;
    const after = before + rows;
    tx.set(ref, { kind: 'exportRows', hour, rows: after, expireAt: Timestamp.fromMillis(now.getTime() + COUNTER_TTL_MS) });
    return { before, after };
  });
}

/** The claim bucket of a repeating export: the network (ASN, else country, else `noasn`) and the UTC hour. */
const claimIdOf = (onceKey: string, geo: Geo, now: Date): string =>
  `${onceKey}_${geo.asn > 0 ? geo.asn : geo.country || 'noasn'}_${utcHourOf(now)}`;

async function runExport(e: ServerExport): Promise<void> {
  const now = new Date();
  const activity: CheckedActivity = {
    type: 'export',
    tenants: e.tenantId ? [e.tenantId] : [],
    at: now.toISOString(),
    uid: e.uid,
    ip: e.ip,
    userAgent: e.userAgent.slice(0, 512),
    functionName: e.functionName,
    ...(e.impersonatedBy ? { impersonatedBy: e.impersonatedBy } : {}),
    details: { kind: e.kind, feature: e.feature, pii: String(e.pii), rows: String(e.rows) },
    count: e.rows,
  };
  // the hour's pii rows, this export included (atomic; before any record, so a repeat and a lost race count too)
  const hour = e.pii && e.rows > 0 && e.uid ? await addPiiRows(e.uid, e.rows, now) : undefined;

  /** the decision for `rows` exported rows; `self` (a claimed doc judged again) is left out of the past activities */
  const decide = (rows: number, self?: string): Decide => async (ctx) => {
    const known = e.kind === 'carddav' && e.uid
      ? await loadKnownNetworks(e.uid).catch(() => NO_NETWORKS)
      : NO_NETWORKS;
    const past: ActorContext = self ? { ...ctx, activities: ctx.activities.filter((a) => a.okey !== self) } : ctx;
    const d = exportDecision(past, {
      type: 'export', kind: e.kind, pii: e.pii, rows, impersonated: !!e.impersonatedBy,
      carddavNewNetwork: e.kind === 'carddav' && isNewNetwork(ctx, known),
      ...(hour ? { hourRows: hour.after } : {}),
    }, now);
    return e.onceKey ? { ...d, raise: d.rules.length > 0 } : d;
  };

  // one lookup: the claim bucket and the recorded network agree
  const geo = await boundedGeo(e.ip);
  if (!e.onceKey) {
    await checkActivity(activity, e.ip, decide(e.rows), { geo });
    return;
  }
  const id = claimIdOf(e.onceKey, geo, now);

  /** a repeat in the bucket: add the rows to the claim; judge again when this export took the hour over E1 */
  const repeat = async (): Promise<void> => {
    const added = await addToClaim(id, e.rows);
    if (!added || !hour || !(hour.before < EXPORT_BURST_ROWS && EXPORT_BURST_ROWS <= hour.after)) return;
    await checkActivity(
      { ...activity, details: { ...activity.details, rows: String(added.after) }, count: hour.after },
      e.ip, decide(added.after, id), { recordedKey: id, geo },
    );
  };
  // an existing claim (checked first) or a lost create race both end in `repeat`
  await checkActivity(activity, e.ip, decide(e.rows), { id, geo, onIdTaken: repeat });
}

/**
 * Records a server-side export and raises its event (spec 1.228 §4.4). Awaited by the caller after its
 * success; resolves within ACTIVITY_CHECK_BUDGET_MS and never throws, so it never changes the caller's answer.
 */
export async function recordServerExport(e: ServerExport): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const work = runExport(e).catch((error: unknown) => {
    logger.warn(`recordServerExport: ${e.functionName} failed (${safeErrorCode(error)})`);
  });
  const timeout = new Promise<void>((resolve) => { timer = setTimeout(resolve, ACTIVITY_CHECK_BUDGET_MS); });
  try {
    await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
