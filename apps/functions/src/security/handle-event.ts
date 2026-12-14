// handleSecurityEvent (spec 1.228 §6.2): the operator's actions on a security event — status
// changes, notes, force logout, disable account, legal hold (§7) and the case-history check.
//
// Operator only: the caller's `users/{uid}` doc is read (role claims are never minted) and must
// pass isOperatorUserData. Every action but `verify` appends exactly one case-history entry with
// `by` = the operator's uid; `verify` only reads.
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
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { SecurityActivityCollection, SecurityEventCollection, SessionCollection, UserCollection } from '@okr/shared-models';
import type { SecurityEventHistoryEntry, SecurityEventModel, SecurityEventStatus } from '@okr/shared-models';
import { zurichStoreDateTime } from '@okr/shared-util-core';
import { checkAppCheckToken, isOperatorUserData } from '@okr/shared-util-functions';
import { appendHistory, verifyHistory } from './history';
import { rememberNetwork } from './known-networks';
import { zurichStoreDateTimeToIso } from './register-session';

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

async function requireOperator(auth: HandleSecurityEventCall['auth']): Promise<string> {
  const uid = auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'user must be authenticated.');
  const snap = await getFirestore().collection(UserCollection).doc(uid).get();
  if (!isOperatorUserData(snap.data())) {
    logger.error(`${CF_NAME}: ${uid} is not the operator`);
    throw new HttpsError('permission-denied', 'Diese Funktion gibt es nur in der Betreiber-App.');
  }
  return uid;
}

/*-------------------------------- effects --------------------------------*/

/** Applies `patch` to every ref in chunks of BATCH_SIZE. */
async function updateAll(refs: DocumentReference[], patch: Record<string, unknown>): Promise<void> {
  const db = getFirestore();
  for (let i = 0; i < refs.length; i += BATCH_SIZE) {
    const batch = db.batch();
    for (const ref of refs.slice(i, i + BATCH_SIZE)) batch.update(ref, patch);
    await batch.commit();
  }
}

/** Seconds between two Zurich StoreDateTimes (0 when either is malformed). */
function durationSeconds(startedAt: string, endedAt: string): number {
  const start = Date.parse(zurichStoreDateTimeToIso(startedAt));
  const end = Date.parse(zurichStoreDateTimeToIso(endedAt));
  return Number.isNaN(start) || Number.isNaN(end) ? 0 : Math.max(0, Math.floor((end - start) / 1000));
}

async function endActiveSessions(uid: string, now: Date): Promise<number> {
  const db = getFirestore();
  const snap = await db.collection(SessionCollection).where('userKey', '==', uid).where('isActive', '==', true).get();
  const endedAt = zurichStoreDateTime(now);
  for (let i = 0; i < snap.docs.length; i += BATCH_SIZE) {
    const batch = db.batch();
    for (const doc of snap.docs.slice(i, i + BATCH_SIZE)) {
      batch.update(doc.ref, { isActive: false, endedAt, durationSeconds: durationSeconds(String(doc.get('startedAt') ?? ''), endedAt) });
    }
    await batch.commit();
  }
  return snap.size;
}

/** Window start of a legal hold: 7 days before the earliest linked activity, else before the event's creation. */
async function holdFrom(event: Pick<SecurityEventModel, 'activityKeys' | 'createdAt'>): Promise<string> {
  const keys = (Array.isArray(event.activityKeys) ? event.activityKeys : []).filter((k) => typeof k === 'string' && DOC_ID.test(k));
  const col = getFirestore().collection(SecurityActivityCollection);
  const ats = (await Promise.all(keys.map((k) => col.doc(k).get())))
    .map((s) => (s.exists ? String(s.get('at') ?? '') : ''))
    .filter((at) => !Number.isNaN(Date.parse(at)));
  const created = zurichStoreDateTimeToIso(String(event.createdAt ?? ''));
  const starts = ats.length ? ats : created ? [created] : [];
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
  ].map((q) => q.where('at', '>=', from).where('at', '<=', to).orderBy('at', 'desc').get());
  const hits = new Map<string, ActivityHit>();
  for (const snap of await Promise.all(queries)) {
    for (const doc of snap.docs) {
      hits.set(doc.ref.path, {
        ref: doc.ref, uid: String(doc.get('uid') ?? ''), ip: String(doc.get('ip') ?? ''), at: String(doc.get('at') ?? ''), hold: doc.get('hold') === true,
      });
    }
  }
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
  const operator = await requireOperator(request.auth);
  const req = parseRequest(request.data);
  const eventRef = getFirestore().collection(SecurityEventCollection).doc(req.eventKey);
  const snap = await eventRef.get();
  if (!snap.exists) throw new HttpsError('not-found', 'security event not found');
  const event = snap.data() as SecurityEventModel;

  if (req.action === 'verify') return verifyHistory(req.eventKey);

  const uid = String(event.uid ?? '');
  const ip = String(event.ip ?? '');
  const now = new Date();
  const nowIso = now.toISOString();
  const details: Record<string, string> = { action: req.action };

  if (req.action === 'forceLogout' || req.action === 'disableAccount') {
    if (!uid) throw new HttpsError('failed-precondition', 'the event names no user');
    if (uid === operator) throw new HttpsError('failed-precondition', 'you cannot lock yourself out');
  }

  switch (req.action) {
    case 'falsePositive':
      if (uid) {
        const device = typeof event.details?.['device'] === 'string' ? event.details['device'] : '';
        await rememberNetwork(uid, Number(event.asn) || 0, device, nowIso, String(event.country ?? ''));
      }
      break;
    case 'forceLogout':
      await getAuth().revokeRefreshTokens(uid);
      details['sessionsEnded'] = String(await endActiveSessions(uid, now));
      break;
    case 'disableAccount':
      await getAuth().updateUser(uid, { disabled: true });
      break;
    case 'legalHold': {
      const from = await holdFrom(event);
      const hits = await activitiesInWindow(uid, ip, from, nowIso);
      await updateAll(hits.filter((h) => !h.hold).map((h) => h.ref), { hold: true });
      await eventRef.update({ legalHold: true });
      Object.assign(details, { hold: 'set', from, to: nowIso, activities: String(hits.length) });
      break;
    }
    case 'releaseHold': {
      const from = await holdFrom(event);
      const others = await otherHolds(req.eventKey);
      const stillNeeded = (h: ActivityHit): boolean =>
        others.some((o) => ((o.uid && o.uid === h.uid) || (o.ip && o.ip === h.ip)) && h.at >= o.from);
      const release = (await activitiesInWindow(uid, ip, from, nowIso)).filter((h) => h.hold && !stillNeeded(h));
      await updateAll(release.map((h) => h.ref), { hold: false });
      await eventRef.update({ legalHold: false });
      Object.assign(details, { hold: 'released', activities: String(release.length) });
      break;
    }
    case 'note':
      await eventRef.update({ note: req.note ?? '' });
      break;
    default:
      break;
  }

  let kind: SecurityEventHistoryEntry['kind'] = req.action === 'note' ? 'note' : req.action === 'legalHold' || req.action === 'releaseHold' ? 'legalHold' : 'action';
  const to = NEXT_STATUS[req.action];
  if (to) {
    const from = event.status ?? 'open';
    await eventRef.update({ status: to, handledBy: operator, handledAt: nowIso });
    Object.assign(details, { from, to });
    if (req.action === 'acknowledge' || req.action === 'falsePositive') kind = 'statusChanged';
  }

  const text = req.note ?? (req.action === 'note' ? '' : `${DEFAULT_TEXT[req.action]}${to ? ` (Status ${event.status ?? 'open'} → ${to})` : ''}`);
  await appendHistory(req.eventKey, { by: operator, kind, text, details });
  logger.info(`${CF_NAME}: ${req.action} on ${req.eventKey} by ${operator}`);
  return { ok: true };
}

/** handleSecurityEvent callable (spec 1.228 §6.2), operator only. */
export const handleSecurityEvent = onCall({ region: REGION, enforceAppCheck: true, cors: true }, async (request) => {
  checkAppCheckToken(request, CF_NAME);
  return processSecurityEvent({ data: request.data, auth: request.auth ? { uid: request.auth.uid } : undefined });
});
