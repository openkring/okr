import { logger } from 'firebase-functions/v2';
import {
  JournalChange, JournalCollection, JournalCommentCollection, JournalEntity, JournalFootprintCollection, JournalImageCollection,
  JournalReactionCollection, JournalSectionCollection, JournalTrackCollection,
} from '@okr/shared-models';
import {
  acceptRecord, commentDocOf, conflictCopyDocOf, isConflictCopyKey, isJournalSectionType, sectionsOf, originalOfCopy, entityStateKey, footprintPageOf, imageDocOf, journalDocOf, materialize, reactionDocOf, sectionDocOf, sortByOrder, trackDocOf, viewOf,
} from '@okr/travel-journal-util';

/** A change record as stored in `journal-changes`, with its server upload time. */
export interface StoredRecord { change: JournalChange; uploadedAtMs: number }

/** A merge-write of one document. */
export interface JournalWrite { path: string; data: Record<string, unknown> }

const ARCHIVED = { isArchived: true };

export function journalPath(journalKey: string, sub?: string, key?: string): string {
  return sub && key ? `${JournalCollection}/${journalKey}/${sub}/${key}` : `${JournalCollection}/${journalKey}`;
}

/**
 * The document one entity materialises to, from ALL its records (spec 1.113 §5.3). Records with a
 * malformed or far-future clock are dropped. Nothing is written before the create record arrived (a set
 * can overtake its create); an archived entity becomes `isArchived: true` — never a delete (an unliked
 * like too).
 */
export function planEntityWrite(records: StoredRecord[], journalKey: string, entity: JournalEntity, entityKey: string, tenants: string[]): JournalWrite | undefined {
  // keys come from the device: a '/' would address a document outside the journal's subcollections
  if (!isJournalKey(journalKey) || !isJournalKey(entityKey)) return undefined;
  const state = materialize(records.filter((r) => acceptRecord(r.change, r.uploadedAtMs)).map((r) => r.change));
  if (!state[entityStateKey(entity, entityKey)]?.created) return undefined;
  switch (entity) {
    case 'journal':
      return { path: journalPath(journalKey), data: journalDocOf(state, journalKey, tenants) ?? ARCHIVED };
    case 'footprint':
      return { path: journalPath(journalKey, JournalFootprintCollection, entityKey), data: footprintPageOf(state, entityKey, tenants) ?? ARCHIVED };
    case 'section':
      return { path: journalPath(journalKey, JournalSectionCollection, entityKey), data: { ...(sectionDocOf(state, entityKey, journalKey, tenants) ?? ARCHIVED) } };
    case 'image':
      return { path: journalPath(journalKey, JournalImageCollection, entityKey), data: { ...(imageDocOf(state, entityKey, journalKey, tenants) ?? ARCHIVED) } };
    case 'comment':
      return { path: journalPath(journalKey, JournalCommentCollection, entityKey), data: commentDocOf(state, entityKey, tenants) ?? ARCHIVED };
    case 'reaction':
      return { path: journalPath(journalKey, JournalReactionCollection, entityKey), data: reactionDocOf(state, entityKey, tenants) ?? ARCHIVED };
    case 'track':
      return { path: journalPath(journalKey, JournalTrackCollection, entityKey), data: { ...(trackDocOf(state, entityKey, journalKey, tenants) ?? ARCHIVED) } };
    default:
      return undefined;
  }
}

/**
 * The section's documents (spec 1.126 §6.3): the original plus one per conflict copy. `records` are
 * every record of the original key and of its copy keys; `existingCopyKeys` the copy docs stored
 * already. A stored copy that is not live now — archived, or its value is no longer lost — is
 * written `{ isArchived: true }`. Nothing is written before the original's create arrived.
 * `footprintKey` is read from the unarchived state: the footprint of an archived section is still wanted.
 * `leftFootprintKeys`: the footprints the section was moved away from; their `sections` list must drop it.
 * A record without a known `type` — an old block from an older build — writes nothing (spec 1.154 decision 4).
 */
export function planSectionWrites(
  records: StoredRecord[], journalKey: string, sectionKey: string, tenants: string[], existingCopyKeys: string[],
): { writes: JournalWrite[]; footprintKey?: string; leftFootprintKeys?: string[] } {
  const accepted = records.filter((r) => acceptRecord(r.change, r.uploadedAtMs)).map((r) => r.change);
  const state = materialize(accepted);
  const entity = state[entityStateKey('section', sectionKey)];
  const unarchived = entity && { ...entity, fields: Object.fromEntries(Object.entries(entity.fields).filter(([field]) => field !== 'archived')) };
  const unarchivedView = viewOf(unarchived);
  if (!isJournalSectionType(unarchivedView?.['type'])) return { writes: [] };
  const original = planEntityWrite(records.filter((r) => r.change.entityKey === sectionKey), journalKey, 'section', sectionKey, tenants);
  if (!original) return { writes: [] };
  const writes: JournalWrite[] = [original];
  const footprint = unarchivedView?.['footprintKey'];
  if (typeof footprint !== 'string') return { writes };
  const live = new Set<string>();
  for (const section of sectionsOf(state, footprint).filter((s) => s.conflictOf === sectionKey)) {
    if (!isJournalKey(section.key)) {
      logger.warn('planSectionWrites: conflict copy with an invalid key skipped', { journalKey, sectionKey });
      continue;
    }
    live.add(section.key);
    writes.push({ path: journalPath(journalKey, JournalSectionCollection, section.key), data: { ...conflictCopyDocOf(section, footprint, journalKey, tenants) } });
  }
  const stored = new Set([...existingCopyKeys, ...records.map((r) => r.change.entityKey)]);
  for (const key of [...stored].sort()) {
    if (isConflictCopyKey(key) && originalOfCopy(key) === sectionKey && isJournalKey(key) && !live.has(key)) {
      writes.push({ path: journalPath(journalKey, JournalSectionCollection, key), data: ARCHIVED });
    }
  }
  const left = accepted.filter((change) => change.entityKey === sectionKey).map((change) => change.fields['footprintKey'])
    .filter((key): key is string => isJournalKey(key) && key !== footprint);
  return { writes, footprintKey: footprint, ...(left.length > 0 ? { leftFootprintKeys: [...new Set(left)] } : {}) };
}

/** The footprint's `sections` list: its live sections in their fractional order, a hero first (as `sectionsOf`). */
export function planFootprintSections(
  journalKey: string, footprintKey: string, sections: { okey: string; order?: string; isArchived?: boolean; type?: unknown }[],
): JournalWrite {
  const live = sortByOrder(sections.filter((s) => s.isArchived !== true));
  const ordered = [...live.filter((s) => s.type === 'hero'), ...live.filter((s) => s.type !== 'hero')];
  return { path: journalPath(journalKey, JournalFootprintCollection, footprintKey), data: { sections: ordered.map((s) => s.okey) } };
}

/** A device-made key (a uuid): safe as one Firestore path segment. */
export function isJournalKey(key: unknown): key is string {
  return typeof key === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(key);
}

/** A journal file name as the device writes it (`<uuid>-2048.jpg`, `<uuid>-video.mp4`, a browser GIF's `<uuid>-anim.gif`): no path, no traversal. */
export function isJournalFileName(name: unknown): name is string {
  return typeof name === 'string'
    && (/^[A-Za-z0-9_-]{1,100}\.jpg$/.test(name) || /^[A-Za-z0-9_-]{1,94}-video\.mp4$/.test(name) || /^[A-Za-z0-9_-]{1,95}-anim\.gif$/.test(name));
}

const MAX_PHOTO_BYTES = 15 * 1024 * 1024;
const MAX_VIDEO_UPLOAD_BYTES = 9_000_000;

/** The headers a signed upload binds a file to: a clip is video/mp4 up to 9 MB, a GIF image/gif and everything else image/jpeg up to 15 MB. */
export function uploadHeadersFor(file: string): { 'Content-Type': string; 'x-goog-content-length-range': string } {
  const video = file.endsWith('-video.mp4');
  return {
    'Content-Type': video ? 'video/mp4' : file.endsWith('-anim.gif') ? 'image/gif' : 'image/jpeg',
    'x-goog-content-length-range': `0,${video ? MAX_VIDEO_UPLOAD_BYTES : MAX_PHOTO_BYTES}`,
  };
}

/** A book map rendered in the browser (`book-map-<name>.jpg`): the only files an upload may overwrite (ruling R9). */
export function isBookMapFileName(name: unknown): name is string {
  return typeof name === 'string' && /^book-map-[A-Za-z0-9_-]+\.jpg$/.test(name) && isJournalFileName(name);
}

/** Whether prepareJournalPhotoUploads hands out an upload URL for an object that exists already: only book maps, on request. */
export function mayOverwrite(name: string, overwrite: unknown): boolean {
  return overwrite === true && isBookMapFileName(name);
}

export function journalObjectPath(tenantId: string, journalKey: string, fileName: string): string {
  return `tenant/${tenantId}/journal/${journalKey}/${fileName}`;
}

/** What to do with the journal's peer secret doc after a journal write (spec 1.154 §9, ruling R13). */
export type PeerSecretPlan =
  | { action: 'none' | 'denied' }
  | { action: 'create' | 'rotate' | 'record'; issuedTo: string[] };

const keysOf = (value: unknown): string[] | undefined =>
  Array.isArray(value) ? [...new Set(value.filter((k): k is string => typeof k === 'string' && k !== ''))] : undefined;

/**
 * Compares who the peer secret was issued to (`issuedTo` on `private/peer`) with the journal's current `authorKeys`
 * — a state comparison, not a one-time diff, so a crash between the journal write and the secret write is repaired
 * by the next run. A key in `issuedTo` that is no longer an author → `rotate` (fresh secret for the current authors);
 * authors only added → `record` the current list without rotating; `issuedTo` missing (a secret from before 1.154) →
 * `record` the current list (no rotation). No secret yet → `create` when `createMissing` (ensureJournalPeerSecret),
 * else nothing: the first author to sync creates it. A doc without `authorKeys` (archived journal) → nothing.
 * `callerKey` (ensureJournalPeerSecret): the caller must be an author in THIS journal doc — the one read in the same
 * transaction — else `denied`, so an author removed after their auth check never receives the renewed secret.
 */
export function planPeerSecret(
  peer: Record<string, unknown> | undefined, journal: Record<string, unknown> | undefined, createMissing = false, callerKey?: string,
): PeerSecretPlan {
  const current = keysOf(journal?.['authorKeys']);
  if (callerKey !== undefined && !(current ?? []).includes(callerKey)) return { action: 'denied' };
  if (!current) return { action: 'none' };
  const secret = peer?.['secret'];
  if (typeof secret !== 'string' || secret === '') return createMissing ? { action: 'create', issuedTo: current } : { action: 'none' };
  const issuedTo = keysOf(peer?.['issuedTo']);
  if (!issuedTo) return { action: 'record', issuedTo: current };
  if (issuedTo.some((key) => !current.includes(key))) return { action: 'rotate', issuedTo: current };
  if (current.some((key) => !issuedTo.includes(key))) return { action: 'record', issuedTo: current };
  return { action: 'none' };
}

/** The tenants of the peer secret doc: the journal's own (read in the same transaction), else the fallback. */
export function peerSecretTenants(journal: Record<string, unknown> | undefined, fallback: string[]): string[] {
  const tenants = keysOf(journal?.['tenants']);
  return tenants && tenants.length > 0 ? tenants : fallback;
}
