import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { logger } from 'firebase-functions/v2';
import { getFirestore } from 'firebase-admin/firestore';

import { AvatarCollection, LocationCollection } from '@okr/shared-models';
import { isRegisterLocation } from '@okr/shared-util-functions';

import { getLocationAvatarCatalog } from './location-avatar.catalog';
import {
  ExistingAvatar, LocationLike, locationAvatarDocId, planLocationAvatar,
} from './location-avatar.util';
import { isImportedSharedPlace } from './shared-place.util';

/**
 * Keeps the shared avatar `avatars/location.<okey>` in step with the location: its shared parent's
 * picture (`parentKey`), else the canton's / Bundesland's, else the country's flag (see
 * location-avatar.util; spec 1.229 §8.2).
 * The doc is tenant-less (`tenants: ['system']`), so every tenant shows it; a hand-uploaded picture
 * is never replaced. Existing locations: scripts/backfill-location-avatars.ts.
 * Address-register locations (spec 1.164) get no avatar: a `system` avatar per home would be
 * streamed to every client and its doc id would list every register okey, defeating the
 * register's no-list rule.
 */
export const onLocationWritten = onDocumentWritten(
  { document: `${LocationCollection}/{id}`, region: 'europe-west6' },
  async (event) => {
    const before = event.data?.before.data() as (LocationLike & { tenants?: string[] }) | undefined;
    const after = event.data?.after.data() as (LocationLike & { tenants?: string[] }) | undefined;
    if (isRegisterLocation(before) || isRegisterLocation(after)) return;
    // shared places (spec 1.229 §8.2, §10): the import script owns every shared avatar
    if (isImportedSharedPlace(before ?? {}) || isImportedSharedPlace(after ?? {})) return;
    if (before && after && before.name === after.name && before.address === after.address
      && (before.parentKey ?? '') === (after.parentKey ?? '')) return;

    const db = getFirestore();
    const ref = db.collection(AvatarCollection).doc(locationAvatarDocId(event.params.id));
    const existing = (await ref.get()).data() as ExistingAvatar | undefined;
    // the parent's picture, if the import has written one (it writes the parents' avatars before any parentKey)
    const parentAvatar = after?.parentKey
      ? ((await db.collection(AvatarCollection).doc(locationAvatarDocId(after.parentKey)).get()).data() as
          (ExistingAvatar & { isArchived?: boolean }) | undefined)
      : undefined;
    const action = planLocationAvatar(
      after, existing, await getLocationAvatarCatalog(),
      parentAvatar && !parentAvatar.isArchived ? parentAvatar.storagePath : undefined,
    );
    if (action.kind === 'set') {
      await ref.set({ tenants: ['system'], isArchived: false, storagePath: action.storagePath });
    } else if (action.kind === 'delete') {
      await ref.delete();
    }
    logger.info(`onLocationWritten: ${action.kind} avatar of location ${event.params.id}`);
  }
);
