// apps/functions/src/person/avatar-mirror.ts
//
// Keeps the shared portrait `avatars/person.<okey>` in step with its person
// (planning/specs/2026-12-11-avatar-tenancy-spec.md §3.1, §4.2). Writes only when the patch is
// defined, so the two triggers cannot loop.

import { logger } from 'firebase-functions/v2';
import { onDocumentCreated, onDocumentWritten } from 'firebase-functions/v2/firestore';
import { getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';

import { AvatarCollection, PersonCollection } from '@okr/shared-models';

import { avatarOverrideIds, avatarTenantsPatch, isPersonAvatarPath, personKeyOfSharedAvatarId } from './avatar-mirror.decide';

const REGION = 'europe-west6';

async function syncPortrait(personKey: string, personTenants: string[] | undefined): Promise<boolean> {
  const ref = getFirestore().collection(AvatarCollection).doc(`person.${personKey}`);
  const snap = await ref.get();
  if (!snap.exists) return false;
  const patch = avatarTenantsPatch(personTenants, snap.get('tenants') as string[] | undefined);
  if (!patch) return false;
  try {
    await ref.update({ tenants: patch });
  } catch (err) {
    // deleted between the read and the write: update must not recreate a stub portrait
    if ((err as { code?: number }).code === 5) return false;
    throw err;
  }
  return true;
}

/** Best-effort, like `deleteAvatarFile` in erasure-execute.ts (not exported there; inline in its ops). */
async function deleteAvatarFile(storagePath: string): Promise<void> {
  try {
    await getStorage().bucket().file(storagePath).delete();
  } catch (err) {
    logger.warn(`avatar mirror: could not delete the avatar file at ${storagePath}: ${String(err)}`);
  }
}

/** Person written → portrait follows its tenants; person deleted → portrait, overrides and files go. */
export const onPersonWrittenAvatar = onDocumentWritten(
  { document: `${PersonCollection}/{id}`, region: REGION },
  async (event) => {
    const personKey = event.params.id;
    const after = event.data?.after;
    if (after?.exists) {
      const written = await syncPortrait(personKey, after.get('tenants') as string[] | undefined);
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
    logger.info(`onPersonWrittenAvatar: person ${personKey} deleted, removed ${existing.length} avatar document(s)`);
  },
);

/** A shared portrait is created → take the tenants of its person right away. */
export const onAvatarCreated = onDocumentCreated(
  { document: `${AvatarCollection}/{id}`, region: REGION },
  async (event) => {
    const personKey = personKeyOfSharedAvatarId(event.params.id);
    if (!personKey) return;
    const person = await getFirestore().collection(PersonCollection).doc(personKey).get();
    if (!person.exists) {
      logger.warn(`onAvatarCreated: portrait ${event.params.id} has no person ${personKey}`);
      return;
    }
    await syncPortrait(personKey, person.get('tenants') as string[] | undefined);
  },
);
