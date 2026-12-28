import { randomBytes } from 'node:crypto';
import { logger } from 'firebase-functions/v2';
import { onDocumentCreated } from 'firebase-functions/v2/firestore';
import { CallableRequest, HttpsError } from 'firebase-functions/v2/https';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';

import {
  JournalChange, JournalChangeCollection, JournalCollection, JournalPeerDoc, JournalPrivateCollection, JournalSectionCollection,
} from '@okr/shared-models';
import { checkAppCheckToken, checkAuthentication } from '@okr/shared-util-functions';
import { originalOfCopy, withCheckedBases } from '@okr/travel-journal-util';

import { privateBucket } from '../_storage/private-bucket';
import { isJournalFileName, journalObjectPath, uploadHeadersFor, planEntityWrite, planFootprintSections, peerSecretTenants, planPeerSecret, planSectionWrites, StoredRecord, mayOverwrite } from './apply-journal-change.logic';
import { requireJournalAuthor } from './journal-auth';

import { onSecureCall } from '../_shared/secure-call';
const REGION = 'europe-west6';
const URL_WINDOW_MS = 15 * 60 * 1000;
const MAX_FILES_PER_CALL = 50;

/**
 * Materialises one uploaded journal record (spec 1.113 §5.3): re-reads ALL records of the touched
 * entity, merges them with the device merge (@okr/travel-journal-util) and writes the result under
 * `journals/{jk}`. Runs one at a time (maxInstances 1, concurrency 1): each run reads every record
 * committed so far, so the last run of an entity always writes its newest state.
 */
export const applyJournalChange = onDocumentCreated(
  { document: `${JournalChangeCollection}/{id}`, region: REGION, maxInstances: 1, concurrency: 1 },
  async (event) => {
    const change = event.data?.data() as JournalChange | undefined;
    if (!change) return;
    const tenants = Array.isArray(change.tenants) ? change.tenants : [];
    if (tenants.length === 0) {
      logger.warn('applyJournalChange: record without tenants', { id: event.params['id'] });
      return;
    }
    const db = getFirestore();
    const toRecord = (d: { data: () => unknown }): StoredRecord => {
      const data = d.data() as JournalChange;
      const uploadedAt = data.uploadedAt as unknown as Timestamp | undefined;
      // a malformed `bases` is dropped: the record counts as legacy (latest wins), like on the devices
      return { change: withCheckedBases(data) as JournalChange, uploadedAtMs: uploadedAt?.toMillis?.() ?? 0 };
    };
    const ofEntity = () => db.collection(JournalChangeCollection).where('journalKey', '==', change.journalKey).where('entity', '==', change.entity);

    if (change.entity === 'section') {
      // a block and its conflict copies (`<block>_c_<hlc>`) materialise together (spec 1.126 §6.3)
      const original = originalOfCopy(change.entityKey);
      const [own, copies, stored] = await Promise.all([
        ofEntity().where('entityKey', '==', original).get(),
        ofEntity().where('entityKey', '>=', `${original}_c_`).where('entityKey', '<', `${original}_c_~`).get(),
        db.collection(`${JournalCollection}/${change.journalKey}/${JournalSectionCollection}`).where('conflictOf', '==', original).get(),
      ]);
      const plan = planSectionWrites([...own.docs, ...copies.docs].map(toRecord), change.journalKey, original, tenants, stored.docs.map((d) => d.id));
      if (plan.writes.length === 0) return;
      // the original and its copies in one batch: a reader never sees the lost value both gone and not yet copied
      const batch = db.batch();
      for (const write of plan.writes) batch.set(db.doc(write.path), write.data);
      await batch.commit();
      // the footprint comes from the unarchived state: the stored doc of an archived block no longer has it
      if (plan.footprintKey) await writeFootprintSections(change.journalKey, plan.footprintKey, tenants);
      // a moved section also leaves the list of the footprint it came from
      for (const left of plan.leftFootprintKeys ?? []) await writeFootprintSections(change.journalKey, left, tenants);
      return;
    }
    const snaps = await ofEntity().where('entityKey', '==', change.entityKey).get();
    const records = snaps.docs.map(toRecord);
    const write = planEntityWrite(records, change.journalKey, change.entity, change.entityKey, tenants);
    if (!write) return;

    if (change.entity === 'footprint') {
      await db.doc(write.path).set(write.data);
      await writeFootprintSections(change.journalKey, change.entityKey, tenants);
      return;
    }
    if (change.entity === 'journal') {
      await db.doc(write.path).set(write.data);
      // after the write: a removed author is no longer in authorKeys, so ensureJournalPeerSecret refuses them the new secret
      await syncPeerSecret(change.journalKey, tenants, false);
      return;
    }
    await db.doc(write.path).set(write.data);
  },
);

/** The journal's peer secret document (authors only, spec 1.113 plan 5). */
function peerSecretRef(journalKey: string) {
  return getFirestore().doc(`${JournalCollection}/${journalKey}/${JournalPrivateCollection}/${JournalPeerDoc}`);
}

/**
 * Brings the peer secret in line with the journal's current `authorKeys` (spec 1.154 §9, ruling R13), in one
 * transaction: a fresh secret when it was issued to someone who is no longer an author (or, with `createMissing`,
 * when there is none yet), `issuedTo` extended when authors were only added. A state comparison, so a run that
 * crashed before this step is repaired by the next journal write or the next ensureJournalPeerSecret call.
 * With `callerKey` (ensureJournalPeerSecret) the caller must be an author in the journal doc read inside this
 * transaction, else permission-denied: an author removed after requireJournalAuthor never gets the renewed secret.
 * The doc's tenants are the journal's own (`tenants` only as the fallback). Returns the secret now stored ('' when none).
 */
async function syncPeerSecret(journalKey: string, tenants: string[], createMissing: boolean, callerKey?: string): Promise<string> {
  const db = getFirestore();
  const ref = peerSecretRef(journalKey);
  return db.runTransaction(async (tx) => {
    const [peerSnap, journalSnap] = await Promise.all([tx.get(ref), tx.get(db.doc(`${JournalCollection}/${journalKey}`))]);
    const peer = peerSnap.data();
    const journal = journalSnap.data();
    const plan = planPeerSecret(peer, journal, createMissing, callerKey);
    if (plan.action === 'denied') throw new HttpsError('permission-denied', 'Not an author of this journal.');
    if (plan.action === 'create' || plan.action === 'rotate') {
      const secret = randomBytes(32).toString('base64');
      tx.set(ref, { secret, tenants: peerSecretTenants(journal, tenants), issuedTo: plan.issuedTo });
      if (plan.action === 'rotate') logger.info(`syncPeerSecret: peer secret of ${journalKey} renewed (an author was removed)`);
      return secret;
    }
    if (plan.action === 'record') tx.update(ref, { issuedTo: plan.issuedTo });
    const stored = peer?.['secret'];
    return typeof stored === 'string' ? stored : '';
  });
}

async function writeFootprintSections(journalKey: string, footprintKey: string, tenants: string[]): Promise<void> {
  const db = getFirestore();
  const snaps = await db.collection(`${JournalCollection}/${journalKey}/${JournalSectionCollection}`).where('footprintKey', '==', footprintKey).get();
  const plan = planFootprintSections(journalKey, footprintKey, snaps.docs.map((d) => ({
    okey: d.id, order: d.data()['order'] as string | undefined, isArchived: d.data()['isArchived'] as boolean | undefined, type: d.data()['type'],
  })));
  // merge: the footprint doc may not exist yet when its first block arrives
  await db.doc(plan.path).set({ ...plan.data, tenants, journalKey }, { merge: true });
}

function fileNames(data: unknown): string[] {
  const files = (data as { files?: unknown } | undefined)?.files;
  if (!Array.isArray(files) || files.length > MAX_FILES_PER_CALL || !files.every(isJournalFileName)) {
    throw new HttpsError('invalid-argument', `files: up to ${MAX_FILES_PER_CALL} journal file names (photos, GIFs and video clips).`);
  }
  return [...new Set(files)];
}

export interface JournalPhotoUpload { file: string; done: boolean; url?: string; headers?: Record<string, string> }

/**
 * Signed v4 PUT URLs for a journal author's photo files in the private bucket (plan 4): image/jpeg (photos, at most 15 MB), image/gif (a browser GIF's original, at most 15 MB) or video/mp4 (clips, at most 9 MB),
 * bound by the headers the device must send verbatim. A file already in the bucket
 * comes back `done` (a retry after a lost response).
 */
export const prepareJournalPhotoUploads = onSecureCall('prepareJournalPhotoUploads',
  { region: REGION, enforceAppCheck: true, cors: true },
  async (request: CallableRequest<unknown>): Promise<{ uploads: JournalPhotoUpload[] }> => {
    checkAppCheckToken(request as never, 'prepareJournalPhotoUploads');
    checkAuthentication(request as never, 'prepareJournalPhotoUploads');
    const caller = await requireJournalAuthor(getFirestore(), request.auth?.uid ?? '', (request.data as { journalKey?: unknown })?.journalKey);
    const bucket = privateBucket();
    // `overwrite: true` re-uploads book maps (drawn again on every export, ruling R9); every other file is written once
    const overwrite = (request.data as { overwrite?: unknown } | undefined)?.overwrite;
    const uploads = await Promise.all(fileNames(request.data).map(async (file): Promise<JournalPhotoUpload> => {
      const object = bucket.file(journalObjectPath(caller.tenantId, caller.journalKey, file));
      const [exists] = await object.exists();
      if (exists && !mayOverwrite(file, overwrite)) return { file, done: true };
      const headers = uploadHeadersFor(file);
      const [url] = await object.getSignedUrl({
        version: 'v4', action: 'write', expires: Date.now() + URL_WINDOW_MS, contentType: headers['Content-Type'],
        extensionHeaders: { 'x-goog-content-length-range': headers['x-goog-content-length-range'] },
      });
      return { file, done: false, url, headers };
    }));
    return { uploads };
  },
);

/** Signed GET URLs (15 min) for a journal's photo files; files not (yet) in the bucket are left out. */
export const signJournalPhotos = onSecureCall('signJournalPhotos',
  { region: REGION, enforceAppCheck: true, cors: true },
  async (request: CallableRequest<unknown>): Promise<{ urls: Record<string, string> }> => {
    checkAppCheckToken(request as never, 'signJournalPhotos');
    checkAuthentication(request as never, 'signJournalPhotos');
    const caller = await requireJournalAuthor(getFirestore(), request.auth?.uid ?? '', (request.data as { journalKey?: unknown })?.journalKey);
    const bucket = privateBucket();
    const urls: Record<string, string> = {};
    await Promise.all(fileNames(request.data).map(async (file) => {
      const object = bucket.file(journalObjectPath(caller.tenantId, caller.journalKey, file));
      const [exists] = await object.exists();
      if (!exists) return;
      [urls[file]] = await object.getSignedUrl({ version: 'v4', action: 'read', expires: Date.now() + URL_WINDOW_MS });
    }));
    return { urls };
  },
);

/**
 * The journal's peer secret for the P2P link (plan 5), created on first request. Authors only — checked again inside
 * the secret's transaction. Removing an author renews it (syncPeerSecret, spec 1.154 §9, ruling R13); the other iPads
 * fetch it on their next online contact.
 */
export const ensureJournalPeerSecret = onSecureCall('ensureJournalPeerSecret',
  { region: REGION, enforceAppCheck: true, cors: true },
  async (request: CallableRequest<unknown>): Promise<{ secret: string }> => {
    checkAppCheckToken(request as never, 'ensureJournalPeerSecret');
    checkAuthentication(request as never, 'ensureJournalPeerSecret');
    const db = getFirestore();
    const caller = await requireJournalAuthor(db, request.auth?.uid ?? '', (request.data as { journalKey?: unknown } | undefined)?.journalKey);
    // the same check as after a journal write: creates a missing secret, and repairs a renewal a crash skipped;
    // the caller is checked again against the journal doc read with the secret (a removal may land in between)
    const secret = await syncPeerSecret(caller.journalKey, [caller.tenantId], true, caller.personKey);
    if (secret === '') throw new HttpsError('failed-precondition', 'The journal has no authors.');
    return { secret };
  },
);

export { exportJournalBook } from './book';
export { journalGuest, manageJournalGuest } from './guest';
export { journalGuestAccess } from './guest-access';
export { notifyJournalGuests } from './notify';
export { convertJournalVideo, prepareJournalVideoUpload, sweepJournalVideoSources } from './journal-video';
