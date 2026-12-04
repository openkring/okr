// apps/functions/src/vault/on-vault-written.ts
//
// `vaults/{vaultKey}` (spec 1.196, rulings R20):
// - create: an office vault is created by the client with memberPersonKeys == [] (the rules forbid a client to
//   set members); this fills them from the responsibility as it is today.
// - delete (only the privacy erasure deletes a vault; the rules deny it): the subcollections (items, shares)
//   and the encrypted files in the private bucket go with it, nothing is left behind.
// Updates return at once.
import { logger } from 'firebase-functions/v2';
import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { getFirestore } from 'firebase-admin/firestore';
import { VaultCollection } from '@okr/shared-models';
import { zurichStoreDate, zurichStoreDateTime } from '@okr/shared-util-core';

import { privateBucket } from '../_storage/private-bucket';
import { readOwner, toVault } from './vault-membership';
import { initialMembers, vaultFilePrefix } from './vault.decide';

const CTX = 'onVaultWritten';

export async function fillOfficeMembers(vaultKey: string): Promise<void> {
  const db = getFirestore();
  const ref = db.collection(VaultCollection).doc(vaultKey);
  const first = toVault(await ref.get());
  if (!first || first.ownerKind !== 'responsibility') return;
  const owner = await readOwner(first);
  let problems: string[] = [];
  const members = await db.runTransaction(async (tx) => {
    const vault = toVault(await tx.get(ref));
    if (!vault || (vault.memberPersonKeys ?? []).length > 0) return undefined; // already filled by the responsibility trigger
    const r = initialMembers(vault, owner, zurichStoreDate());
    problems = r.problems;
    if (r.members.length === 0) return [];
    tx.update(ref, { memberPersonKeys: r.members, handoverFrom: '', handoverUntil: '', updatedAt: zurichStoreDateTime() });
    return r.members;
  });
  if (problems.length > 0) logger.warn(`${CTX}: vault ${vaultKey}: ${problems.join('; ')} — treated as not valid`);
  if (members) logger.info(`${CTX}: office vault ${vaultKey} created, ${members.length} member(s)`);
}

export async function purgeVault(vaultKey: string, tenantId: string): Promise<void> {
  const db = getFirestore();
  await db.recursiveDelete(db.collection(VaultCollection).doc(vaultKey));
  if (tenantId) await privateBucket().deleteFiles({ prefix: vaultFilePrefix(tenantId, vaultKey) });
  logger.info(`${CTX}: vault ${vaultKey} deleted, entries, shares and files removed`);
}

export const onVaultWritten = onDocumentWritten(
  { document: `${VaultCollection}/{vaultKey}`, region: 'europe-west6' },
  async (event) => {
    const vaultKey = event.params['vaultKey'];
    const existedBefore = !!event.data?.before.exists;
    const existsAfter = !!event.data?.after.exists;
    try {
      if (!existedBefore && existsAfter) await fillOfficeMembers(vaultKey);
      else if (existedBefore && !existsAfter) {
        const tenants = event.data?.before.get('tenants');
        await purgeVault(vaultKey, Array.isArray(tenants) && typeof tenants[0] === 'string' ? tenants[0] : '');
      }
    } catch (err) {
      logger.error(`${CTX}: vault ${vaultKey} failed`, err);
    }
  },
);
