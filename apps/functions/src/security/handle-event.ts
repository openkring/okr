// handleSecurityEvent (spec 1.228 §6.2): the operator's actions on a security event — status
// changes, notes, force logout, disable account, legal hold (§7) and the case-history check.
//
// Operator only: the caller's `users/{uid}` doc is read (role claims are never minted) and must
// pass isOperatorUserData. Every action but `verify` appends exactly one case-history entry with
// `by` = the operator's uid — also when its effect fails or applies only in part: the entry then
// carries `details.outcome` ('partial' | 'failed'), the step flags and the error code (never the
// message), and the call fails with `internal`. The event's own changes (status, handledBy/At,
// legalHold, note) are written in the history transaction, so they and the entry are atomic, and
// the previous status is read there. A refusal before any effect (not operator, bad input, no
// user on the event, own account) changes nothing and writes no entry. `verify` only reads.
//
// Legal hold covers the event and every security-activity of the event's uid and ip from 7 days
// before its earliest activity (or its creation) until now. Releasing a hold keeps an activity
// held while another held event involves the activity's uid or ip and the activity is not older
// than that event's window start — a deliberate over-approximation (the other hold's end is not
// stored), so a release never drops evidence another case still needs.
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import type { DocumentReference } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { HttpsError } from 'firebase-functions/v2/https';
import { SecurityActivityCollection, SecurityEventCollection, SessionCollection } from '@okr/shared-models';
import type { SecurityEventHistoryEntry, SecurityEventModel, SecurityEventStatus } from '@okr/shared-models';
import { zurichStoreDateTime } from '@okr/shared-util-core';
import { checkAppCheckToken } from '@okr/shared-util-functions';
import { appendHistory, verifyHistory } from './history';
import { rememberNetwork } from './known-networks';
import { CLEAR_AFTER_MS } from './retention';
import { zurichStoreDateTimeToIso } from './register-session';
import { requireOperator } from './require-operator';

import { onSecureCall } from '../_shared/secure-call';
const CF_NAME = 'handleSecurityEvent';
const REGION = 'europe-west6';

const ACTIONS = ['acknowledge', 'falsePositive', 'note', 'forceLogout', 'disableAccount', 'legalHold', 'releaseHold', 'verify'] as const;
export type HandleSecurityEventAction = (typeof ACTIONS)[number];

export interface HandleSecurityEventRequest {
  eventKey: string;
  action: HandleSecurityEventAction;
  note?: string;
}

export type HandleSecurityEventResponse = { ok: true } | { ok: boolean; brokenAt?: number };

/** The parts of a CallableRequest the handler reads (lets the tests call it without the SDK). */
export interface HandleSecurityEventCall {
  data: unknown;
  auth?: { uid: string };
}

/** A legal hold reaches this far before the event's first activity (spec 1.228 §6.2). */
export const HOLD_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;
/** Writes per batch (Firestore allows 500; headroom for the next schema change). */
const BATCH_SIZE = 400;
/** Activities per read: an address of a long attack can have very many. */
const PAGE_SIZE = 1000;
const NOTE_MAX = 2000;
const DOC_ID = /^[A-Za-z0-9_-]{1,128}$/;

/** status an action moves the event to; absent = the status stays */
const NEXT_STATUS: Partial<Record<HandleSecurityEventAction, SecurityEventStatus>> = {
  acknowledge: 'acknowledged',
  falsePositive: 'falsePositive',
  forceLogout: 'actioned',
  disableAccount: 'actioned',
};

const DEFAULT_TEXT: Record<Exclude<HandleSecurityEventAction, 'verify' | 'note'>, string> = {
  acknowledge: 'Zur Kenntnis genommen',
  falsePositive: 'Als harmlos markiert',
  forceLogout: 'Abmelden erzwungen',
  disableAccount: 'Konto gesperrt',
  legalHold: 'Beweise gesichert',
  releaseHold: 'Beweissicherung aufgehoben',
};

/*-------------------------------- input --------------------------------*/

function parseRequest(raw: unknown): HandleSecurityEventRequest {
  const d = (raw ?? {}) as Record<string, unknown>;
  const eventKey = d['eventKey'];
  if (typeof eventKey !== 'string' || !DOC_ID.test(eventKey)) throw new HttpsError('invalid-argument', 'eventKey is missing or invalid');
  const action = d['action'];
  if (!ACTIONS.includes(action as HandleSecurityEventAction)) throw new HttpsError('invalid-argument', 'unknown action');
  const rawNote = d['note'];
  if (rawNote !== undefined && rawNote !== null && typeof rawNote !== 'string') throw new HttpsError('invalid-argument', 'note must be a string');
  const note = typeof rawNote === 'string' ? rawNote.trim() : '';
  if (note.length > NOTE_MAX) throw new HttpsError('invalid-argument', `note is longer than ${NOTE_MAX} characters`);
  if (action === 'note' && !note) throw new HttpsError('invalid-argument', 'note is required');
  return { eventKey, action: action as HandleSecurityEventAction, ...(note ? { note } : {}) };
}

/*-------------------------------- effects --------------------------------*/

/** The step flags of an action, recorded in its history entry (strings only, like all details). */
type Steps = Record<string, string>;

/** Applies `patch` to every ref in chunks of BATCH_SIZE; `steps.batchesCommitted` tracks 'k/m'. */
async function updateAll(refs: DocumentReference[], patch: Record<string, unknown> | ((ref: DocumentReference) => Record<string, unknown>), steps: Steps): Promise<void> {
  const db = getFirestore();
  const total = Math.ceil(refs.length / BATCH_SIZE);
  steps['batchesCommitted'] = `0/${total}`;
  for (let i = 0; i < refs.length; i += BATCH_SIZE) {
    const batch = db.batch();
    for (const ref of refs.slice(i, i + BATCH_SIZE)) batch.update(ref, typeof patch === 'function' ? patch(ref) : patch);
    await batch.commit();
    steps['batchesCommitted'] = `${i / BATCH_SIZE + 1}/${total}`;
  }
}

/** Seconds between two Zurich StoreDateTimes (0 when either is malformed). */
function durationSeconds(startedAt: string, endedAt: string): number {
  const start = Date.parse(zurichStoreDateTimeToIso(startedAt));
  const end = Date.parse(zurichStoreDateTimeToIso(endedAt));
  return Number.isNaN(start) || Number.isNaN(end) ? 0 : Math.max(0, Math.floor((end - start) / 1000));
}

/** Ends the uid's active sessions, marked `endedBy: 'forceLogout'` so a heartbeat never revives them. */
async function endActiveSessions(uid: string, now: Date, steps: Steps): Promise<void> {
  const snap = await getFirestore().collection(SessionCollection).where('userKey', '==', uid).where('isActive', '==', true).get();
  const endedAt = zurichStoreDateTime(now);
  const startedAt = new Map(snap.docs.map((d) => [d.ref.path, String(d.get('startedAt') ?? '')]));
  steps['sessionsFound'] = String(snap.size);
  await updateAll(snap.docs.map((d) => d.ref), (ref) => ({
    isActive: false, endedAt, endedBy: 'forceLogout', durationSeconds: durationSeconds(startedAt.get(ref.path) ?? '', endedAt),
  }), steps);
  steps['sessionsEnded'] = String(snap.size);
}

/** Window start of a legal hold: 7 days before the earlier of the event's creation and its earliest linked activity. */
export async function holdFrom(event: Pick<SecurityEventModel, 'activityKeys' | 'createdAt'>): Promise<string> {
  const keys = (Array.isArray(event.activityKeys) ? event.activityKeys : []).filter((k) => typeof k === 'string' && DOC_ID.test(k));
  const col = getFirestore().collection(SecurityActivityCollection);
  const ats = (await Promise.all(keys.map((k) => col.doc(k).get())))
    .map((s) => (s.exists ? String(s.get('at') ?? '') : ''))
    .filter((at) => !Number.isNaN(Date.parse(at)));
  const created = zurichStoreDateTimeToIso(String(event.createdAt ?? ''));
  // createdAt always counts: activityKeys is capped (newest kept), so the earliest kept key can move
  // later while a hold is set — the window must not shrink, or releaseHold strands older holds.
  const starts = [...ats, ...(created ? [created] : [])];
  const earliest = starts.length ? Math.min(...starts.map((s) => Date.parse(s))) : Date.now();
  return new Date(earliest - HOLD_LOOKBACK_MS).toISOString();
}

interface ActivityHit { ref: DocumentReference; uid: string; ip: string; at: string; hold: boolean }

/** Activities of `uid` and of `ip` with from ≤ at ≤ to, de-duplicated (index uid/at and ip/at). */
async function activitiesInWindow(uid: string, ip: string, from: string, to: string): Promise<ActivityHit[]> {
  const col = getFirestore().collection(SecurityActivityCollection);
  const queries = [
    ...(uid ? [col.where('uid', '==', uid)] : []),
    ...(ip ? [col.where('ip', '==', ip)] : []),
  ].map((q) => q.where('at', '>=', from).where('at', '<=', to).orderBy('at', 'desc').limit(PAGE_SIZE));
  const hits = new Map<string, ActivityHit>();
  await Promise.all(queries.map(async (query) => {
    for (let snap = await query.get(); ; snap = await query.startAfter(snap.docs[snap.docs.length - 1]).get()) {
      for (const doc of snap.docs) {
        hits.set(doc.ref.path, {
          ref: doc.ref, uid: String(doc.get('uid') ?? ''), ip: String(doc.get('ip') ?? ''), at: String(doc.get('at') ?? ''), hold: doc.get('hold') === true,
        });
      }
      if (snap.size < PAGE_SIZE) return;
    }
  }));
  return [...hits.values()];
}

/**
 * Every other held event with its uid, ip and window start. All of them, not only those sharing the
 * event's uid or ip: an activity of this window can belong to another case through its own uid or
 * ip (same user, different network). Holds are few — the page lists each one so none is forgotten.
 */
async function otherHolds(eventKey: string): Promise<{ uid: string; ip: string; from: string }[]> {
  const snap = await getFirestore().collection(SecurityEventCollection).where('legalHold', '==', true).get();
  const others = snap.docs.filter((d) => d.id !== eventKey).map((d) => d.data() as SecurityEventModel);
  return Promise.all(others.map(async (e) => ({ uid: String(e.uid ?? ''), ip: String(e.ip ?? ''), from: await holdFrom(e) })));
}

/*-------------------------------- handler --------------------------------*/

export async function processSecurityEvent(request: HandleSecurityEventCall): Promise<HandleSecurityEventResponse> {
  const operator = await requireOperator(request.auth?.uid, CF_NAME);
  const req = parseRequest(request.data);
  const event = await loadEvent(req.eventKey);
  if (req.action === 'verify') return verifyHistory(req.eventKey);
  return perform(operator, { ...req, action: req.action }, event);
}

/**
 * The legal hold of one event, exactly as the action `legalHold` sets it (activities, event, one history entry).
 * Throws when it was not applied completely. The caller has checked that `operator` is the operator.
 */
export async function setLegalHold(eventKey: string, operator: string): Promise<void> {
  await perform(operator, { eventKey, action: 'legalHold' }, await loadEvent(eventKey));
}

async function loadEvent(eventKey: string): Promise<SecurityEventModel> {
  const snap = await getFirestore().collection(SecurityEventCollection).doc(eventKey).get();
  if (!snap.exists) throw new HttpsError('not-found', 'security event not found');
  return snap.data() as SecurityEventModel;
}

type EffectRequest = HandleSecurityEventRequest & { action: Exclude<HandleSecurityEventAction, 'verify'> };

/** Carries out one action: its effect, the changes of the event and the history entry. */
async function perform(operator: string, req: EffectRequest, event: SecurityEventModel): Promise<{ ok: true }> {
  const uid = String(event.uid ?? '');
  const ip = String(event.ip ?? '');
  const now = new Date();
  const nowIso = now.toISOString();

  if (req.action === 'forceLogout' || req.action === 'disableAccount') {
    if (!uid) throw new HttpsError('failed-precondition', 'the event names no user');
    if (uid === operator) throw new HttpsError('failed-precondition', 'you cannot lock yourself out');
  }

  // ── the effect: whatever happens, exactly one history entry records how far it got
  const steps: Steps = {};
  let outcome: Outcome = 'ok';
  let errorCode = '';
  try {
    await runEffect(req, event, uid, ip, now, steps);
  } catch (err) {
    outcome = partiallyApplied(steps) ? 'partial' : 'failed';
    errorCode = errorCodeOf(err);
    logger.error(`${CF_NAME}: ${req.action} on ${req.eventKey} ${outcome}`, { errorCode });
  }

  const to = NEXT_STATUS[req.action];
  const applied = outcome !== 'failed';
  const kind: SecurityEventHistoryEntry['kind'] = req.action === 'note'
    ? 'note'
    : req.action === 'legalHold' || req.action === 'releaseHold'
      ? 'legalHold'
      : to && req.action !== 'forceLogout' && req.action !== 'disableAccount' ? 'statusChanged' : 'action';
  const details: Record<string, string> = { action: req.action, outcome, ...steps, ...(errorCode ? { errorCode } : {}) };
  if (req.action === 'legalHold') details['hold'] = 'set';
  if (req.action === 'releaseHold') details['hold'] = 'released';

  const action = req.action;
  const defaultText = action === 'note' ? '' : DEFAULT_TEXT[action];
  await appendHistory(req.eventKey, { by: operator, kind, text: '', details }, (current) => {
    const patch: Record<string, unknown> = {};
    const extra: Record<string, string> = {};
    let text = req.note ?? defaultText;
    if (to && applied) {
      const from = String(current['status'] ?? 'open');
      Object.assign(patch, { status: to, handledBy: operator, handledAt: nowIso });
      Object.assign(extra, { from, to });
      if (!req.note) text = `${text} (Status ${from} → ${to})`;
    }
    if (req.action === 'note') patch['note'] = req.note ?? '';
    if (req.action === 'legalHold' && applied) patch['legalHold'] = true; // a partial hold still freezes the event
    if (req.action === 'releaseHold' && outcome === 'ok') {
      patch['legalHold'] = false;
      // past the clear pass's watermark: a released event older than 90 days loses ip/userAgent now
      const createdIso = zurichStoreDateTimeToIso(String(current['createdAt'] ?? ''));
      if (createdIso && Date.parse(createdIso) < now.getTime() - CLEAR_AFTER_MS) Object.assign(patch, { ip: '', userAgent: '' });
    }
    if (outcome !== 'ok') text = `${text} (${outcome === 'partial' ? 'teilweise ausgeführt' : 'fehlgeschlagen'})`;
    return { patch, entry: { text, details: extra } };
  });

  if (outcome !== 'ok') throw new HttpsError('internal', `${req.action} ${outcome}`);
  logger.info(`${CF_NAME}: ${req.action} on ${req.eventKey}`);
  return { ok: true };
}

type Outcome = 'ok' | 'partial' | 'failed';

/** The error's code only (auth/…, a gRPC status, an HttpsError code) — never its message. */
function errorCodeOf(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' || typeof code === 'number' ? String(code) : 'unknown';
}

/** Did a failed action leave something behind (account disabled, tokens revoked, some batches written)? */
function partiallyApplied(steps: Steps): boolean {
  if (steps['accountDisabled'] === 'true' || steps['tokensRevoked'] === 'true') return true;
  const committed = /^(\d+)\//.exec(steps['batchesCommitted'] ?? '');
  return !!committed && Number(committed[1]) > 0;
}

async function runEffect(req: HandleSecurityEventRequest, event: SecurityEventModel, uid: string, ip: string, now: Date, steps: Steps): Promise<void> {
  const nowIso = now.toISOString();
  switch (req.action) {
    case 'falsePositive':
      if (uid) {
        const device = typeof event.details?.['device'] === 'string' ? event.details['device'] : '';
        steps['networkRemembered'] = 'false';
        await rememberNetwork(uid, Number(event.asn) || 0, device, nowIso, String(event.country ?? ''));
        steps['networkRemembered'] = 'true';
      }
      return;
    case 'forceLogout':
      steps['tokensRevoked'] = 'false';
      await getAuth().revokeRefreshTokens(uid);
      steps['tokensRevoked'] = 'true';
      await endActiveSessions(uid, now, steps);
      return;
    case 'disableAccount':
      steps['accountDisabled'] = 'false';
      await getAuth().updateUser(uid, { disabled: true });
      steps['accountDisabled'] = 'true';
      // disabling only blocks new sign-ins and token refreshes: end what is already running, as forceLogout does
      steps['tokensRevoked'] = 'false';
      await getAuth().revokeRefreshTokens(uid);
      steps['tokensRevoked'] = 'true';
      await endActiveSessions(uid, now, steps);
      return;
    case 'legalHold': {
      const from = await holdFrom(event);
      Object.assign(steps, { from, to: nowIso });
      const hits = await activitiesInWindow(uid, ip, from, nowIso);
      steps['activities'] = String(hits.length);
      await updateAll(hits.filter((h) => !h.hold).map((h) => h.ref), { hold: true }, steps);
      return;
    }
    case 'releaseHold': {
      const from = await holdFrom(event);
      const others = await otherHolds(req.eventKey);
      const stillNeeded = (h: ActivityHit): boolean =>
        others.some((o) => ((o.uid && o.uid === h.uid) || (o.ip && o.ip === h.ip)) && h.at >= o.from);
      const release = (await activitiesInWindow(uid, ip, from, nowIso)).filter((h) => h.hold && !stillNeeded(h));
      steps['activities'] = String(release.length);
      // the nightly clear pass has moved past a held doc (its watermark), so a released activity older
      // than 90 days loses ip/userAgent here, in the same write (spec 1.228 §7)
      const clearBefore = new Date(now.getTime() - CLEAR_AFTER_MS).toISOString();
      const oldRefs = new Set(release.filter((h) => h.at < clearBefore).map((h) => h.ref.path));
      steps['activitiesCleared'] = String(oldRefs.size);
      await updateAll(release.map((h) => h.ref), (ref) => (oldRefs.has(ref.path) ? { hold: false, ip: '', userAgent: '' } : { hold: false }), steps);
      return;
    }
    default:
      return;
  }
}

/** handleSecurityEvent callable (spec 1.228 §6.2), operator only. */
export const handleSecurityEvent = onSecureCall('handleSecurityEvent', { region: REGION, enforceAppCheck: true, cors: true }, async (request) => {
  checkAppCheckToken(request, CF_NAME);
  return processSecurityEvent({ data: request.data, auth: request.auth ? { uid: request.auth.uid } : undefined });
});
