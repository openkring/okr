// apps/functions/src/person/avatar-mirror.ts
//
// Keeps the shared portrait `avatars/person.<okey>` in step with its person
// (planning/specs/2026-12-11-avatar-tenancy-spec.md §3.1, §4.2). Writes only when the patch is
// defined, so the two triggers cannot loop. Triggers arrive out of order, so the event snapshot's
// tenants are never trusted: syncPortrait re-reads person and portrait in one transaction.

import { logger } from 'firebase-functions/v2';
import { onDocumentCreated, onDocumentWritten } from 'firebase-functions/v2/firestore';
import { Firestore, getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';

import { AvatarCollection, PersonCollection } from '@okr/shared-models';

import { deletePersonDocuments } from '../_storage/person-documents';
import { isPersonAvatarPath } from '../_storage/person-avatar-path';
import { avatarOverrideIds, avatarTenantsPatch, personKeyOfSharedAvatarId } from './avatar-mirror.decide';

const REGION = 'europe-west6';

/**
 * Aligns `avatars/person.<personKey>` with the person's current tenants. Reads both documents fresh inside
 * one transaction; a missing portrait or person is a no-op (a deleted person is the delete branch's job).
 * @returns true when the portrait was written
 */
export async function syncPortrait(personKey: string, db: Firestore = getFirestore()): Promise<boolean> {
  const personRef = db.collection(PersonCollection).doc(personKey);
  const avatarRef = db.collection(AvatarCollection).doc(`person.${personKey}`);
  return db.runTransaction(async (tx) => {
    const avatar = await tx.get(avatarRef);
    if (!avatar.exists) return false;
    const person = await tx.get(personRef);
    if (!person.exists) return false;
    const patch = avatarTenantsPatch(person.get('tenants') as string[] | undefined, avatar.get('tenants') as string[] | undefined);
    if (!patch) return false;
    tx.update(avatarRef, { tenants: patch });
    return true;
  });
}

/** Best-effort, like `deleteAvatarFile` in erasure-execute.ts (not exported there; inline in its ops). */
async function deleteAvatarFile(storagePath: string): Promise<void> {
  try {
    await getStorage().bucket().file(storagePath).delete();
  } catch (err) {
    logger.warn(`avatar mirror: could not delete the avatar file at ${storagePath}: ${String(err)}`);
  }
}

/** Person written → portrait follows its tenants; person deleted → portrait, overrides, files and personal documents go. */
export const onPersonWrittenAvatar = onDocumentWritten(
  { document: `${PersonCollection}/{id}`, region: REGION },
  async (event) => {
    const personKey = event.params.id;
    const after = event.data?.after;
    if (after?.exists) {
      const written = await syncPortrait(personKey);
      if (written) logger.info(`onPersonWrittenAvatar: aligned the portrait of ${personKey}`);
      return;
    }
    const before = event.data?.before;
    if (!before?.exists) return;

    const db = getFirestore();
    const ids = avatarOverrideIds(personKey, before.get('tenants') as string[] | undefined);
    const snaps = await Promise.all(ids.map((id) => db.collection(AvatarCollection).doc(id).get()));
    const existing = snaps.filter((s) => s.exists);
    for (const s of existing) {
      const path = (s.get('storagePath') as string | undefined) ?? '';
      if (path !== '') {
        if (isPersonAvatarPath(path, personKey)) await deleteAvatarFile(path);
        else logger.warn(`onPersonWrittenAvatar: not deleting unexpected storagePath '${path}' of ${s.id}`);
      }
      await s.ref.delete();
    }
    // the personal documents have no Firestore document: after this nothing would point to them any more
    for (const tenantId of (before.get('tenants') as string[] | undefined) ?? []) {
      try {
        await deletePersonDocuments(tenantId, personKey);
      } catch (err) {
        logger.error(`onPersonWrittenAvatar: personal documents of ${personKey} in ${tenantId} remain: ${String(err)}`);
      }
    }
    logger.info(`onPersonWrittenAvatar: person ${personKey} deleted, removed ${existing.length} avatar document(s)`);
  },
);

/** A shared portrait is created → take the tenants of its person right away. */
export const onAvatarCreated = onDocumentCreated(
  { document: `${AvatarCollection}/{id}`, region: REGION },
  async (event) => {
    const personKey = personKeyOfSharedAvatarId(event.params.id);
    if (!personKey) return;
    const written = await syncPortrait(personKey);
    if (written) logger.info(`onAvatarCreated: aligned the portrait of ${personKey}`);
  },
);
