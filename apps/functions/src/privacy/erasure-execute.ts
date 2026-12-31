import { createHash, randomUUID } from 'node:crypto';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import type { DocumentSnapshot, Firestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { logger } from 'firebase-functions/v2';

import {
  AddressCollection, AvatarCollection, ErasureLogCollection, PersonCollection, ProspectCollection, ProspectFilesSubcollection,
  UserCollection,
} from '@okr/shared-models';
import { writeAddressDirectory } from '@okr/shared-util-functions';
import { DateFormat, getTodayStr } from '@okr/shared-util-core';

import { isPersonAvatarPath } from '../_storage/person-avatar-path';
import { deletePersonDocuments, PERSON_DOCUMENTS_ROW } from '../_storage/person-documents';
import { privateBucket } from '../_storage/private-bucket';
import { namesOfKey, resolveArrayItemDocs, resolveDocs } from './subject-data-map';
import type { ErasurePreview } from './erasure-preview';
import type { SubjectCtx, SubjectDataEntry } from './types';

/**
 * The erasure executor (5B, task C2).
 *
 * Two decisions shape everything in this file:
 *
 * **D-P5-2 — a tenant exit is a detach, never a global delete.** The person, the user
 * account, the vault addresses and the avatar are shared across tenancies. This run
 * strips `ctx.tenantId` from them and hard-deletes them if and only if the person's
 * `tenants[]` empties as a result — re-read at that moment, never taken from the
 * preview. Nothing returned, logged or notified may state or imply that another tenancy
 * exists, which is why `ErasureResult.personDeleted` is internal and the callable's
 * response deliberately reads the same either way.
 *
 * **D-L2 — the detach must reach the address documents themselves.** Raw vault access is
 * granted against the *address* document's own `tenants[]`
 * (`canReadVault` → `belongsToTenant(resource.data)`), not the parent's. Detaching only
 * the person leaves every address still stamped with the departing tenant raw-readable
 * by that tenant's privileged and memberAdmin users — ssn, dob and iban included —
 * indefinitely after the member has left. Skipping step 4 does not merely leave a gap;
 * it makes the erasure *create* the exposure.
 *
 * Every side effect goes through `ErasureOps` so the order and the decisions are
 * unit-tested without an emulator; `firestoreErasureOps()` is the production wiring.
 */

/** Salt for the pseudonym. A secret (Secret Manager) because the person-key space is
 * small enough to enumerate: an unsalted hash reverses to a person in seconds. */
function configuredSalt(): string {
  return process.env['ERASURE_SALT'] ?? '';
}

/**
 * A stable, human-readable German pseudonym for one person **in one tenant**.
 *
 * Salted with the tenant id as well as the secret, so the same person erased in two
 * tenants yields two unrelated pseudonyms — nothing can be joined back across tenants.
 * Treat the secret as write-once: rotating it changes future pseudonyms while leaving
 * past ones in place, which is harmless (nothing joins on the pseudonym) but makes the
 * register inconsistent to read.
 */
export function pseudonymFor(tenantId: string, personKey: string, salt = configuredSalt()): string {
  if (salt === '') {
    throw new Error('ERASURE_SALT is not configured — refusing to write a brute-forceable pseudonym.');
  }
  const hash = createHash('sha256').update(`${tenantId}:${personKey}:${salt}`).digest('hex');
  return `Gelöschtes Mitglied #${hash.slice(0, 8)}`;
}

/**
 * Which of a row's `anonymizeFields` carries the pseudonym: exactly one per identity,
 * the field a UI renders as the display name. Everything else in the list — keys,
 * foreign ids, birth years, zip codes, IBANs, first names, nicknames — is CLEARED.
 *
 * Pseudonymizing them instead would be worse than useless: `memberBirthYear` next to a
 * category is a quasi-identifier in a club this size, and `memberBexioId` is a live join
 * key into a system where the name still lives. And filling every name field with the
 * same pseudonym renders as "Gelöschtes Mitglied #ab12 Gelöschtes Mitglied #ab12".
 */
function isDisplayNameField(path: string): boolean {
  const last = path.split('.').pop()?.toLowerCase() ?? '';
  return last === 'name' || last === 'name2' || last === 'lastname'
    || last === 'authorname' || last === 'username';
}

/** Whether an array element — an `AvatarInfo`, a wrapper like `{ person: AvatarInfo }`, or a
 * bare person key in a derived key list (`contracts.partyPersonKeys`) — identifies the
 * subject. Mirrors the `matches` predicates in the subject-data map. */
function elementIdentifies(element: unknown, personKey: string): boolean {
  if (!personKey) return false;
  if (typeof element === 'string') return element === personKey;
  if (element === null || typeof element !== 'object') return false;
  const el = element as Record<string, unknown>;
  if (el['key'] === personKey) return true;
  const person = el['person'] as Record<string, unknown> | undefined;
  return person?.['key'] === personKey;
}

/**
 * `'parties[].avatar'` — an array of records whose `avatar` prop is an `AvatarInfo`, where the
 * RECORD must survive (a contract keeps its borrower slot; spec 1.5 §5.2: "party name
 * pseudonymised, amounts kept"). Unlike a plain array field, which drops the subject's
 * element, this keeps the element and pseudonymises only its avatar: name2 carries the
 * pseudonym, every other identity field is cleared, the record's own fields (`role`) stay.
 */
const ELEMENT_AVATAR_PATH = /^(.+)\[\]\.([^.[\]]+)$/;

/**
 * `'attendees[].actedByKey='` — an array of records where `<prop>` is a person-key STAMP of a second
 * party (the grantee who signed the attendee up under a Vollmacht, spec 1.180). Every element stays;
 * only `<prop>` is cleared on the elements where it equals the subject's key. Checked before
 * `ELEMENT_AVATAR_PATH`, which the same string would otherwise match.
 */
const ELEMENT_STAMP_PATH = /^(.+)\[\]\.([^.[\]=]+)=$/;

/**
 * `'attendance{}'` — a MAP keyed by personKey whose values carry an `AvatarInfo` in `person` and the
 * writer's personKey in `by` (`CalEventModel.attendance`). Erasure
 *  - deletes the subject's own entry (`attendance.<key>` = FieldValue.delete(); an entry keyed
 *    differently but whose `person.key` is the subject goes the same way), and
 *  - clears `by` on OTHER people's entries the subject wrote (`attendance.<otherKey>.by` = '').
 * Both are field-path updates, never a rewrite of the map: a trainer confirming another child at
 * the same moment must not be lost (spec 1.132 §5.3 designed the map for exactly that). The event
 * (date, title, who else was there) stays. If a touched key is not a plain id, the whole map is
 * rewritten instead (see `attendancePatch`); nothing is ever skipped.
 */
/** A map key that a dotted field-path string addresses unambiguously. */
const PLAIN_MAP_KEY = /^[A-Za-z0-9_-]+$/;
const MAP_BY_PERSON_PATH = /^([^.[\]{}]+)\{\}$/;

function attendancePatch(field: string, value: unknown, personKey: string): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  if (!personKey || value === null || typeof value !== 'object' || Array.isArray(value)) return patch;
  const map = value as Record<string, unknown>;

  // 1 — what has to change: delete the subject's own entry, clear `by` on the others'.
  const drop = new Set<string>();
  const clearBy = new Set<string>();
  for (const [key, entry] of Object.entries(map)) {
    if (key === personKey || elementIdentifies(entry, personKey)) drop.add(key);
    else if ((entry as Record<string, unknown> | null)?.['by'] === personKey) clearBy.add(key);
  }
  if (drop.size === 0 && clearBy.size === 0) return patch;

  // 2 — per-entry field paths, ONLY when every touched key is a plain id. Clients write attendance
  //     keys through FieldPath, so a key can hold a dot, a backtick, a slash, brackets, a space...,
  //     none of which a dotted path string addresses correctly. Skipping such an entry would leave the
  //     subject's data behind (erasure failing open), so in that rare case the WHOLE map is rewritten
  //     without the subject and with `by` cleared. That rewrite can lose a concurrent confirmation of
  //     another child; accepted for this case only, the alternative is an incomplete erasure.
  const touched = [...drop, ...clearBy];
  if (!touched.every((key) => PLAIN_MAP_KEY.test(key))) {
    const rebuilt: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(map)) {
      if (drop.has(key)) continue;
      rebuilt[key] = clearBy.has(key) ? { ...(entry as Record<string, unknown>), by: '' } : entry;
    }
    patch[field] = rebuilt;
    return patch;
  }

  for (const key of drop) patch[`${field}.${key}`] = FieldValue.delete();
  for (const key of clearBy) patch[`${field}.${key}.by`] = '';
  return patch;
}

/**
 * `'generated.answers{*Key}'` — a map where the entry `<name>Key` holds the key of the record that the
 * entry `<name>` names (spec 1.246). Where that key is the subject's, the name becomes the pseudonym and
 * the key is cleared. The map is rewritten as a whole.
 */
const NAMED_KEY_PATH = /^([^[\]{}]+)\{\*([A-Za-z]+)\}$/;

/**
 * `'signing.startedBy=uid'` — the login (not the personKey) of somebody who did something with the record. Cleared only when
 * it is the subject's; the group around it carries no `key` to tell.
 */
const UID_STAMP_PATH = /^([^[\]{}=]+)=uid$/;

function pseudonymiseNamedKeys(value: unknown, suffix: string, personKey: string, pseudonym: string): Record<string, unknown> | undefined {
  const names = namesOfKey(value, suffix, personKey);
  if (names.length === 0) return undefined;
  return { ...(value as Record<string, unknown>), ...Object.fromEntries(names.flatMap((name) => [[name, pseudonym], [`${name}${suffix}`, '']])) };
}

function clearElementStamps(value: unknown, prop: string, personKey: string): unknown[] | undefined {
  if (!personKey || !Array.isArray(value)) return undefined;
  let changed = false;
  const next = value.map((el) => {
    if (el === null || typeof el !== 'object' || (el as Record<string, unknown>)[prop] !== personKey) return el;
    changed = true;
    return { ...(el as Record<string, unknown>), [prop]: '' };
  });
  return changed ? next : undefined;
}

function pseudonymiseElementAvatars(
  value: unknown, prop: string, personKey: string, pseudonym: string,
): unknown[] | undefined {
  if (!personKey || !Array.isArray(value)) return undefined;
  let changed = false;
  const next = value.map((el) => {
    const avatar = (el as Record<string, unknown> | null)?.[prop] as Record<string, unknown> | undefined;
    if (!avatar || avatar['key'] !== personKey || (avatar['modelType'] ?? 'person') !== 'person') return el;
    changed = true;
    return {
      ...(el as Record<string, unknown>),
      [prop]: { ...avatar, key: '', name1: '', name2: pseudonym, label: '', type: '', subType: '' },
    };
  });
  return changed ? next : undefined;
}

/** The tenant-shared documents steps 3–5 handle by hand; every other `detach` row goes through step 1b. */
const PARENT_OWNED = new Set(['persons', 'users', 'addresses', 'avatars']);

/**
 * The Firestore update patch that anonymizes ONE document for ONE subject.
 *
 * Honours contract step 5 of `SubjectDataEntry`: a nested `AvatarInfo` group is only
 * overwritten when its `.key` is the subject's (a task carries an author *and* an
 * assignee), and an array field loses only the matching element (a group keeps its other
 * admins). Dotted keys are Firestore field paths, so a patch never rewrites a whole map.
 * `'<array>[].<prop>'` keeps the element and pseudonymises its embedded avatar instead
 * (see `ELEMENT_AVATAR_PATH`); `'<map>{}'` drops the subject's entry from a map keyed by person
 * key (see `MAP_BY_PERSON_PATH`); `'<array>[].<prop>='` clears a second party's person-key stamp
 * on the elements and keeps them (see `ELEMENT_STAMP_PATH`); `'<map>{*<suffix>}'` pseudonymises the
 * names a map holds next to the subject's key (see `NAMED_KEY_PATH`); `'<path>=uid'` clears the
 * subject's login (see `UID_STAMP_PATH`).
 *
 * Returns `{ anonymizedAt }` alone when the subject appears in none of the row's fields;
 * the executor treats that as "nothing to do" and does not write it.
 */
export function anonymizePatch(
  entry: SubjectDataEntry,
  doc: DocumentSnapshot,
  ctx: SubjectCtx,
  pseudonym: string,
  now: string,
): Record<string, unknown> {
  const patch: Record<string, unknown> = { anonymizedAt: now };

  for (const field of entry.anonymizeFields ?? []) {
    // several paths may rewrite the same array (`attendees`, then `attendees[].actedByKey=`):
    // each works on the result of the previous one, never on the stale snapshot
    const current = (path: string): unknown => (path in patch ? patch[path] : doc.get(path));

    const elementStamp = ELEMENT_STAMP_PATH.exec(field);
    if (elementStamp) {
      const [, arrayField, prop] = elementStamp;
      const next = clearElementStamps(current(arrayField), prop, ctx.personKey);
      if (next) patch[arrayField] = next;
      continue;
    }

    const elementAvatar = ELEMENT_AVATAR_PATH.exec(field);
    if (elementAvatar) {
      const [, arrayField, prop] = elementAvatar;
      const next = pseudonymiseElementAvatars(current(arrayField), prop, ctx.personKey, pseudonym);
      if (next) patch[arrayField] = next;
      continue;
    }

    const mapField = MAP_BY_PERSON_PATH.exec(field);
    if (mapField) {
      Object.assign(patch, attendancePatch(mapField[1], doc.get(mapField[1]), ctx.personKey));
      continue;
    }

    const namedKeys = NAMED_KEY_PATH.exec(field);
    if (namedKeys) {
      const [, mapPath, suffix] = namedKeys;
      const next = pseudonymiseNamedKeys(current(mapPath), suffix, ctx.personKey, pseudonym);
      if (next) patch[mapPath] = next;
      continue;
    }

    const uidStamp = UID_STAMP_PATH.exec(field);
    if (uidStamp) {
      if (ctx.uid && doc.get(uidStamp[1]) === ctx.uid) patch[uidStamp[1]] = '';
      continue;
    }

    const value = current(field);

    if (Array.isArray(value)) {
      const kept = value.filter((el) => !elementIdentifies(el, ctx.personKey));
      if (kept.length !== value.length) patch[field] = kept;
      continue;
    }

    // A dotted path is a nested group (`counterparty.key`, `author.name2`). Touch it only
    // when the group is the subject's — otherwise a second party on the same document
    // gets anonymized along with them.
    const segments = field.split('.');
    if (segments.length > 1) {
      const group = segments.slice(0, -1).join('.');
      if (doc.get(`${group}.key`) !== ctx.personKey) continue;
      // an organisation or a resource can have the same key
      if (['org', 'resource'].includes(String(doc.get(`${group}.modelType`)))) continue;
    }

    // Flat fields are safe to write unconditionally: the row's query already established
    // that this document is the subject's, and a legacy document missing the field still
    // ends up in its erased state rather than keeping a stale one.
    patch[field] = isDisplayNameField(field) ? pseudonym : '';
  }

  // A derived copy of the identity (contracts.index 'p:<name1> <name2>') is recomputed from the
  // anonymized document — otherwise the erased name survives in the search index.
  if (entry.recomputeDerived && Object.keys(patch).length > 1) {
    Object.assign(patch, entry.recomputeDerived(applyPatch(doc.data() ?? {}, patch)));
  }

  return patch;
}

/**
 * The patch that clears the subject's identity inside ONE element of a row's
 * `anonymizeArrayItems.arrayField` — the subject as a second party on someone else's
 * document. The element survives with its keys; only `clearProps` become `''`. Returns
 * `undefined` when the subject is in no element or every prop is already blank, so a
 * re-run writes nothing. The whole array is rewritten (Firestore cannot address one
 * element), from the snapshot just read. No `anonymizedAt` is stamped: the document is
 * another member's record and is not anonymised as a whole.
 */
export function arrayItemsPatch(
  entry: SubjectDataEntry,
  doc: DocumentSnapshot,
  ctx: SubjectCtx,
  extraKeys: readonly string[] = [],
): Record<string, unknown> | undefined {
  const spec = entry.anonymizeArrayItems;
  if (!spec || !ctx.personKey) return undefined;
  if (spec.arrayField === '') {
    // the document itself is the record: a top-level stamp (`invitations.actedByKey`)
    if (doc.get(spec.keyProp) !== ctx.personKey) return undefined;
    const patch: Record<string, unknown> = {};
    for (const prop of spec.clearProps) {
      const v = doc.get(prop);
      if (v !== undefined && v !== '') patch[prop] = '';
    }
    return Object.keys(patch).length > 0 ? patch : undefined;
  }
  const value = doc.get(spec.arrayField);
  if (!Array.isArray(value)) return undefined;
  let changed = false;
  const next = value.map((el) => {
    if (el === null || typeof el !== 'object') return el;
    const rec = el as Record<string, unknown>;
    if (rec[spec.keyProp] !== ctx.personKey && !extraKeys.includes(rec[spec.keyProp] as string)) return el;
    const cleared = { ...rec };
    for (const prop of spec.clearProps) {
      if (prop in cleared && cleared[prop] !== '') {
        cleared[prop] = '';
        changed = true;
      }
    }
    return cleared;
  });
  return changed ? { [spec.arrayField]: next } : undefined;
}

/** The document as it reads after `patch` (dotted keys are Firestore field paths). Pure. */
function applyPatch(data: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = structuredClone(data);
  for (const [path, value] of Object.entries(patch)) {
    const segments = path.split('.');
    let node = out;
    for (const seg of segments.slice(0, -1)) {
      const next = node[seg];
      node = (node[seg] = next !== null && typeof next === 'object' && !Array.isArray(next) ? next : {}) as Record<string, unknown>;
    }
    const last = segments[segments.length - 1];
    if (value === FieldValue.delete()) delete node[last];
    else node[last] = value;
  }
  return out;
}

export interface DocPatch {
  readonly doc: DocumentSnapshot;
  readonly patch: Record<string, unknown>;
}

export interface DetachResult {
  readonly detached: number;
  readonly deleted: number;
}

/** One entry in `erasure-log`: evidence that an erasure ran, with **no personal data** —
 * no name, no e-mail, no personKey, no uid, and nothing that would tell a reading admin
 * whether the person still exists in another tenant (D-P5-2). */
export interface ErasureLogEntry {
  readonly okey: string;
  readonly tenantId: string;
  readonly tenants: string[];       // for belongsToTenant() in firestore.rules
  readonly executedAt: string;
  readonly pseudonym: string;
  readonly counts: Record<string, number>;
  readonly trigger: 'self' | 'partial' | 'lifecycle' | 'admin';
}

/** Every side effect the executor performs. Injected so the ordering and the D-P5-2 /
 * D-L2 decisions are testable; `firestoreErasureOps()` is the production implementation. */
export interface ErasureOps {
  /** MUST go through `resolveDocs` — `find` alone returns other members' documents. */
  resolve(entry: SubjectDataEntry, ctx: SubjectCtx): Promise<DocumentSnapshot[]>;
  deleteAll(docs: readonly DocumentSnapshot[]): Promise<number>;
  patchAll(patches: readonly DocPatch[]): Promise<number>;
  /** MUST go through `resolveArrayItemDocs` — the row's `anonymizeArrayItems` documents, tenant-scoped. */
  resolveArrayItems(entry: SubjectDataEntry, ctx: SubjectCtx): Promise<DocumentSnapshot[]>;
  /** arrayRemove(tenantId) on each doc; hard-delete the ones whose `tenants[]` empties. */
  detachTenant(docs: readonly DocumentSnapshot[], tenantId: string): Promise<DetachResult>;
  loadAddresses(parentKey: string): Promise<DocumentSnapshot[]>;
  /**
   * BOTH avatar documents of the subject: the bare `person.<okey>` shared default and the
   * tenant-scoped `<tenantId>.person.<okey>` (`avatar.util.avatarDocId`, 2026-08-07). Looking
   * up the bare id alone stopped finding a tenant's own picture the moment ids became
   * tenant-scoped — the document would still be deleted by its `SUBJECT_DATA_MAP` row, but the
   * Storage object behind it would never be reaped, leaving an unsigned imgix URL alive after
   * an erasure (spec 5.6 §5, the exact case that was closed).
   */
  loadAvatars(parentKey: string, tenantId: string): Promise<DocumentSnapshot[]>;
  /** Delete the avatar's Storage object — §10: the image is a copy of person data and
   *  `storage.rules` does not hide it, so it must be deleted, not merely dereferenced. */
  deleteAvatarFile(storagePath: string): Promise<void>;
  /**
   * Delete one object of the PRIVATE bucket (spec 1.209 §4.6: the bytes of a prospect's private files). Unlike
   * `deleteAvatarFile` a failure is not swallowed: the metadata document is the only reference to the object,
   * so the erasure must stop before it deletes the document (a retry then finds both again). A missing
   * object is fine.
   */
  deletePrivateFile(storagePath: string): Promise<void>;
  /**
   * Delete the personal documents of the subject in this tenant (private bucket, no Firestore document) and return their
   * number. A failure is not swallowed: once the person is detached nothing points to these files any more.
   */
  deletePersonDocuments(tenantId: string, personKey: string): Promise<number>;
  loadPerson(personKey: string): Promise<DocumentSnapshot | undefined>;
  loadUser(uid: string): Promise<DocumentSnapshot | undefined>;
  /** Fresh read of `person.tenants` AFTER the detach, inside a transaction. */
  personTenantsAfterDetach(personKey: string): Promise<string[]>;
  deleteAuthUser(uid: string): Promise<void>;
  rebuildAddressDirectory(parentKey: string): Promise<void>;
  writeErasureLog(entry: ErasureLogEntry): Promise<void>;
}

/** Internal result. **Not the callable's response shape** — `personDeleted` and
 * `authUserDeleted` would disclose whether another tenancy exists (D-P5-2). */
export interface ErasureResult {
  readonly executedAt: string;
  readonly pseudonym: string;
  readonly counts: Record<string, number>;
  readonly addressesDetached: number;
  readonly addressesDeleted: number;
  readonly personDeleted: boolean;
  readonly authUserDeleted: boolean;
}

export interface ErasureOptions {
  readonly salt?: string;
  readonly now?: string;
  readonly trigger?: ErasureLogEntry['trigger'];
}

function tenantsOf(doc: DocumentSnapshot): string[] {
  return (doc.get('tenants') as string[] | undefined) ?? [];
}

/** Delete the image behind an avatar document that has just been deleted (§10, D-L2).
 *  A document with no `storagePath` has no file to reap — that is not an error. `storagePath` is
 *  client-writable, so only an upload path of the person being erased is followed
 *  (`isPersonAvatarPath`): a forged path is skipped and logged, never deleted with admin rights. */
async function deleteAvatarObject(avatar: DocumentSnapshot, personKey: string, ops: ErasureOps): Promise<void> {
  const storagePath = (avatar.get('storagePath') as string | undefined) ?? '';
  if (storagePath === '') return;
  if (!isPersonAvatarPath(storagePath, personKey)) {
    logger.warn(`eraseMyData: not deleting an avatar file with an unexpected storagePath (${avatar.ref?.path ?? avatar.id})`);
    return;
  }
  await ops.deleteAvatarFile(storagePath);
}

/**
 * The private-bucket object behind a prospect file document (`prospects/{okey}/files/{id}`), or '' when the
 * document is not one or its `storagePath` is not where that file must be. The path is checked against the
 * document's own location and tenants (mirror of `isProspectFilePath` and the rules): a forged path never
 * makes the erasure delete another object.
 */
export function prospectFileObject(doc: DocumentSnapshot): string {
  const files = doc.ref?.parent;
  const prospect = files?.parent;
  if (files?.id !== ProspectFilesSubcollection || prospect?.parent?.id !== ProspectCollection) return '';
  const path = (doc.get('storagePath') as string | undefined) ?? '';
  const tenants = (doc.get('tenants') as string[] | undefined) ?? [];
  const ok = tenants.some((t) => {
    const prefix = `tenant/${t}/prospect/${prospect.id}/files/${doc.id}-`;
    return path.startsWith(prefix) && path.length > prefix.length && !path.slice(prefix.length).includes('/');
  });
  if (!ok && path !== '') logger.warn(`eraseMyData: ignoring a prospect file with an unexpected storagePath (${doc.ref.path})`);
  return ok ? path : '';
}

/**
 * Runs the erasure in the pinned order: deletes → tenant detach of the other shared rows
 * (step 1b: `onTenantExit: 'detach'` rows that are not parent-owned, e.g. trainer-profiles;
 * the document goes only when its `tenants[]` empties) → anonymizations → tenant detach of
 * the shared parent documents → D-L2 address/avatar detach → the conditional hard delete →
 * the projection rebuild → the log. Reordering any of it breaks a property:
 *
 * - deletes before anonymizations, so a document that is both is gone before it is patched;
 * - step 1b right after the deletes and before the anonymizations: its rows are never
 *   anonymized, and it reads them while the tenant filter in `resolveDocs` still matches;
 * - the detach after both, so the tenant filter in `resolveDocs` still matches while the
 *   rows are being read;
 * - `rebuildAddressDirectory` LAST, because a *delete* of the last address may not fire
 *   the parent trigger and a stale projection would outlive the erasure;
 * - the log after everything, so its counts describe what actually happened.
 */
export async function executeErasure(
  ctx: SubjectCtx,
  preview: ErasurePreview,
  entries: readonly SubjectDataEntry[],
  ops: ErasureOps,
  options: ErasureOptions = {},
): Promise<ErasureResult> {
  if (preview.blockers.length > 0) {
    throw new Error('executeErasure: refusing to run — the preview reports open blockers.');
  }
  const executedAt = options.now ?? getTodayStr(DateFormat.StoreDateTime);
  const pseudonym = pseudonymFor(ctx.tenantId, ctx.personKey, options.salt);
  const counts: Record<string, number> = {};

  // 1 — deletes. `onTenantExit: 'detach'` rows (persons, users, addresses, avatars) are
  //     excluded here even though their `onErasure` is 'delete': they are shared across
  //     tenancies and are handled by steps 3–5.
  for (const entry of entries.filter((e) => e.onErasure === 'delete' && e.onTenantExit !== 'detach')) {
    const docs = await ops.resolve(entry, ctx);
    if (docs.length === 0) continue;
    // The bytes of a prospect's private files go BEFORE their metadata documents: the document is the only
    // reference to the object, so deleting it first would orphan the bytes for good (spec 1.209 §4.6).
    for (const doc of docs) {
      const object = prospectFileObject(doc);
      if (object !== '') await ops.deletePrivateFile(object);
    }
    counts[entry.collection] = await ops.deleteAll(docs);
  }

  // 1a — the personal documents: files without a Firestore document, so no row of the map reaches them.
  const personDocuments = await ops.deletePersonDocuments(ctx.tenantId, ctx.personKey);
  if (personDocuments > 0) counts[PERSON_DOCUMENTS_ROW] = personDocuments;

  // 1b — shared documents of other rows (`onTenantExit: 'detach'`, e.g. trainer-profiles): the
  //      tenant is stripped, and the document goes only when `tenants[]` empties (detachTenant).
  //      The four parent-owned documents have their own, ordered steps 3–5 below.
  for (const entry of entries.filter((e) => e.onTenantExit === 'detach' && !PARENT_OWNED.has(e.collection))) {
    const docs = await ops.resolve(entry, ctx);
    if (docs.length === 0) continue;
    counts[entry.collection] = (await ops.detachTenant(docs, ctx.tenantId)).detached;
  }

  // 2 — anonymizations (patch only; amounts, dates and document references survive).
  for (const entry of entries.filter((e) => e.onErasure === 'anonymize')) {
    const docs = await ops.resolve(entry, ctx);
    const patches = docs
      .map((doc) => ({ doc, patch: anonymizePatch(entry, doc, ctx, pseudonym, executedAt) }))
      // a patch of `anonymizedAt` alone means the subject was in none of the row's
      // fields — stamping it would claim a change that did not happen
      .filter((p) => Object.keys(p.patch).length > 1);
    if (patches.length === 0) continue;
    counts[entry.collection] = await ops.patchAll(patches);
  }

  // 2b — the subject as an element of someone else's document (a recipient of another
  //      member's file transfer): clear the element's identity props, keep everything else.
  for (const entry of entries.filter((e) => e.anonymizeArrayItems)) {
    const extraKeys = (await entry.anonymizeArrayItems?.extraKeys?.(ctx)) ?? [];
    const patches = (await ops.resolveArrayItems(entry, ctx))
      .map((doc) => ({ doc, patch: arrayItemsPatch(entry, doc, ctx, extraKeys) }))
      .filter((p): p is DocPatch => !!p.patch);
    if (patches.length === 0) continue;
    counts[entry.collection] = (counts[entry.collection] ?? 0) + await ops.patchAll(patches);
  }

  // 3 — tenant detach of the shared parent documents.
  const shared = [await ops.loadPerson(ctx.personKey), await ops.loadUser(ctx.uid)]
    .filter((d): d is DocumentSnapshot => !!d && tenantsOf(d).includes(ctx.tenantId));
  if (shared.length > 0) await ops.detachTenant(shared, ctx.tenantId);

  // 4 — D-L2: the same treatment for every address of the parent and for the avatar.
  const stamped = (await ops.loadAddresses(ctx.parentKey)).filter((a) => tenantsOf(a).includes(ctx.tenantId));
  const addressResult = stamped.length > 0
    ? await ops.detachTenant(stamped, ctx.tenantId)
    : { detached: 0, deleted: 0 };
  for (const avatar of await ops.loadAvatars(ctx.parentKey, ctx.tenantId)) {
    if (!tenantsOf(avatar).includes(ctx.tenantId)) continue;
    const avatarResult = await ops.detachTenant([avatar], ctx.tenantId);
    // The Storage object dies with the document, never before it: while the avatar is
    // still stamped with another tenant, that tenant is entitled to display it, and a
    // deleted file would leave every remaining tenancy with a broken image. Per document,
    // not per subject — a tenant-scoped avatar empties on this detach while the shared
    // default usually survives it.
    if (avatarResult.deleted > 0) await deleteAvatarObject(avatar, ctx.personKey, ops);
  }

  // 5 — the hard delete, only when this was the last tenancy. Re-read, never inferred
  //     from the preview: a join in another tenant between preview and execution would
  //     otherwise cost the person their record.
  const remaining = await ops.personTenantsAfterDetach(ctx.personKey);
  const personDeleted = remaining.length === 0;
  if (personDeleted) {
    // anything still stamped with another tenant here is inconsistent data, not a second
    // tenancy — the person carries none.
    const leftover = (await ops.loadAddresses(ctx.parentKey)).filter((a) => tenantsOf(a).length > 0);
    if (leftover.length > 0) await ops.deleteAll(leftover);
    const person = await ops.loadPerson(ctx.personKey);
    const user = await ops.loadUser(ctx.uid);
    const remainingAvatars = await ops.loadAvatars(ctx.parentKey, ctx.tenantId);
    const toDelete = [person, user, ...remainingAvatars].filter((d): d is DocumentSnapshot => !!d);
    if (toDelete.length > 0) await ops.deleteAll(toDelete);
    for (const avatar of remainingAvatars) await deleteAvatarObject(avatar, ctx.personKey, ops);
    await ops.deleteAuthUser(ctx.uid);
  }

  // 6 — the projection. Explicit, because a delete of the last address may not fire the
  //     parent trigger and a stale `address-directory` doc would outlive the erasure.
  await ops.rebuildAddressDirectory(ctx.parentKey);

  // 7 — evidence.
  await ops.writeErasureLog({
    okey: randomUUID(),
    tenantId: ctx.tenantId,
    tenants: [ctx.tenantId],
    executedAt,
    pseudonym,
    counts,
    trigger: options.trigger ?? 'self',
  });

  return {
    executedAt,
    pseudonym,
    counts,
    addressesDetached: addressResult.detached,
    addressesDeleted: addressResult.deleted,
    personDeleted,
    authUserDeleted: personDeleted,
  };
}

// ────────────────────────────────────────────────────────────────────────────────────
// Production wiring.
// ────────────────────────────────────────────────────────────────────────────────────

/** Firestore caps a batch at 500 writes; 400 leaves room for the odd extra. */
const BATCH_SIZE = 400;

function chunk<T>(items: readonly T[], size = BATCH_SIZE): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

async function docOrUndefined(db: Firestore, collection: string, id: string): Promise<DocumentSnapshot | undefined> {
  if (!id) return undefined;
  const snapshot = await db.collection(collection).doc(id).get();
  return snapshot.exists ? snapshot : undefined;
}

export function firestoreErasureOps(db: Firestore = getFirestore()): ErasureOps {
  return {
    resolve: (entry, ctx) => resolveDocs(entry, ctx),
    resolveArrayItems: (entry, ctx) => resolveArrayItemDocs(entry, ctx),

    deleteAll: async (docs) => {
      for (const part of chunk(docs)) {
        const batch = db.batch();
        for (const doc of part) batch.delete(doc.ref);
        await batch.commit();
      }
      return docs.length;
    },

    patchAll: async (patches) => {
      for (const part of chunk(patches)) {
        const batch = db.batch();
        for (const p of part) batch.update(p.doc.ref, p.patch);
        await batch.commit();
      }
      return patches.length;
    },

    detachTenant: async (docs, tenantId) => {
      let detached = 0;
      let deleted = 0;
      for (const part of chunk(docs)) {
        const batch = db.batch();
        for (const doc of part) {
          const remaining = tenantsOf(doc).filter((t) => t !== tenantId);
          if (remaining.length === 0) {
            batch.delete(doc.ref);
            deleted++;
          } else {
            batch.update(doc.ref, { tenants: FieldValue.arrayRemove(tenantId) });
          }
          detached++;
        }
        await batch.commit();
      }
      return { detached, deleted };
    },

    loadAddresses: async (parentKey) => {
      const snapshot = await db.collection(AddressCollection).where('parentKey', '==', parentKey).get();
      return snapshot.docs;
    },

    loadAvatars: async (parentKey, tenantId) => (await Promise.all([
      docOrUndefined(db, AvatarCollection, parentKey),                 // shared default
      docOrUndefined(db, AvatarCollection, `${tenantId}.${parentKey}`), // this tenant's own
    ])).filter((d): d is DocumentSnapshot => !!d),

    deleteAvatarFile: async (storagePath) => {
      try {
        await getStorage().bucket().file(storagePath).delete();
      } catch (err) {
        // Best-effort, like deleteAuthUser: the document is already gone, and an image
        // that was never uploaded (or already reaped) must not fail the erasure. It is
        // logged, because a file that survives its document is a residual copy.
        logger.warn(`eraseMyData: could not delete the avatar file at ${storagePath}: ${String(err)}`);
      }
    },

    deletePrivateFile: async (storagePath) => {
      await privateBucket().file(storagePath).delete({ ignoreNotFound: true });
    },

    deletePersonDocuments: (tenantId, personKey) => deletePersonDocuments(tenantId, personKey),

    loadPerson: (personKey) => docOrUndefined(db, PersonCollection, personKey),
    loadUser: (uid) => docOrUndefined(db, UserCollection, uid),

    personTenantsAfterDetach: async (personKey) => db.runTransaction(async (tx) => {
      const snapshot = await tx.get(db.collection(PersonCollection).doc(personKey));
      if (!snapshot.exists) return [];
      return (snapshot.get('tenants') as string[] | undefined) ?? [];
    }),

    deleteAuthUser: async (uid) => {
      try {
        await getAuth().deleteUser(uid);
      } catch (err) {
        // The Firestore side is already erased at this point; a missing or already
        // deleted Auth user must not roll the run back into an inconsistent state.
        logger.warn(`eraseMyData: could not delete the auth user: ${String(err)}`);
      }
    },

    rebuildAddressDirectory: (parentKey) => writeAddressDirectory(db, parentKey),

    writeErasureLog: async (entry) => {
      await db.collection(ErasureLogCollection).doc(entry.okey).set(entry);
    },
  };
}
