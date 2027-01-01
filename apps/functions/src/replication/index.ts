import { getFirestore, QueryDocumentSnapshot } from 'firebase-admin/firestore';
import * as logger from "firebase-functions/logger";
import { onDocumentWritten } from "firebase-functions/v2/firestore";

import { AddressCollection, AddressModel, AppConfigCollection, CHANNEL_PRIVACY_INPUTS, MembershipCollection, OrgCollection, OwnershipCollection, PersonalRelCollection, PersonCollection, PrivacySettings, ReservationCollection, ResourceCollection, WorkrelCollection } from "@okr/shared-models";
import {
  demoteFavorites,
  getActiveAddresses,
  getAllMembershipsOfMember, getAllMembershipsOfOrg,
  getAllOwnershipsOfOwner, getAllOwnershipsOfResource,
  getAllPersonalRelsOfObject, getAllPersonalRelsOfSubject,
  getAllReservationsOfReserver, getAllReservationsOfResource,
  getAllWorkrelsOfObject, getAllWorkrelsOfSubject,
  hasChanged,
  healDecision,
  healResidence,
  isIndexOnlyChange,
  isLeftoverOperatorRow,
  mergeDuplicateAddresses,
  parseParentKey,
  reapDeletedPerson,
  rebuildDirectoryForTenant,
  shareAddressWithOperator,
  shareSubjectWithOperator,
  shouldMergeOnWrite,
  shouldShareSubject,
  syncAddressOwnerName,
  syncBirthYearReplicas,
  syncDateOfDeathReplicas,
  syncOwnerNameOnAddresses,
  syncResidenceTenants,
  updateFavoriteZipCode,
  writeAddressDirectory
} from "@okr/shared-util-functions";
import { addressIdentity, getStoreDateYear } from "@okr/shared-util-core";

import type { GroupWrittenEvent } from "../group/group-written-event";

const db = () => getFirestore();

/**
 * The tenants of an address parent (`persons/<key>.tenants` / `orgs/<key>.tenants`), or
 * undefined when the parent doc or its tenants are missing (spec 1.164: then the residence's
 * tenants are left as they are).
 */
async function getParentTenants(parentKey: string): Promise<string[] | undefined> {
  const parsed = parseParentKey(parentKey);
  if (!parsed) return undefined;
  const snap = await db().collection(parsed.parentCollection).doc(parsed.parentId).get();
  const tenants = snap.exists ? snap.data()?.['tenants'] : undefined;
  return Array.isArray(tenants) ? tenants as string[] : undefined;
}

/** True when the `tenants` field differs between two versions of a parent doc (order-sensitive, like the projection diff). */
function tenantsChanged(before: Record<string, unknown> | undefined, after: Record<string, unknown> | undefined): boolean {
  return JSON.stringify(before?.['tenants'] ?? null) !== JSON.stringify(after?.['tenants'] ?? null);
}

/**
 * Gives a person or org created in a club to the operator tenant (bka) too, with its addresses and its personal
 * and work relations. Runs before anything derives from the tenants, so the projections below see the new one.
 */
async function shareNewSubject(modelType: 'person' | 'org', id: string, event: GroupWrittenEvent['data']): Promise<void> {
  const created = event?.after.createTime?.toMillis() ?? 0;
  if (!shouldShareSubject(event?.before.data(), event?.after.data(), Date.now() - created)) return;
  try {
    await shareSubjectWithOperator(db(), modelType, id);
  } catch (error) {
    logger.error(`Error sharing ${modelType} ${id} with the operator:`, { error });
  }
}

/**
 * Synchronizes a set of related documents with new (denormalized) data.
 * Each relation type is handled independently: a failure (e.g. a missing index)
 * is logged but does NOT prevent the other relation types from being synced.
 * @param label a human-readable label for logging (e.g. 'membership')
 * @param sourceId the id of the changed source document (for logging)
 * @param collection the Firestore collection of the related documents
 * @param relations the related documents to (potentially) update
 * @param newData the denormalized data to write if it has changed
 */
async function syncRelations(
  label: string,
  sourceId: string,
  collection: string,
  relations: { okey: string }[],
  newData: Record<string, unknown>
): Promise<void> {
  try {
    for (const relation of relations) {
      if (hasChanged(relation, newData)) {
        await db().doc(`${collection}/${relation.okey}`).update(newData);
        logger.info(`Successfully updated ${label} ${relation.okey} for ${sourceId}`);
      }
    }
  } catch (error) {
    logger.error(`Error syncing ${label} for ${sourceId}:`, { error });
  }
}

/**
 * Fetches related documents, isolating failures so that one failing query
 * (e.g. a missing composite index) does not abort the whole replication.
 */
async function fetchRelations<T>(label: string, sourceId: string, fetch: () => Promise<T[]>): Promise<T[]> {
  try {
    return await fetch();
  } catch (error) {
    logger.error(`Error fetching ${label} for ${sourceId}:`, { error });
    return [];
  }
}

/**
 * BE AWARE OF RECURSIVE TRIGGERS !
 * 
 * address -> person/org (favZipCode)
 * resource -> ownership, reservation
 * person -> ownership, membership, personalRel, workingRel, reservation
 * org -> ownership, membership, workingRel, reservation
 * group -> membership
 * 
 * As a general rule, there must be no trigger on any relationships (the create-only ones in operator-share do not recurse).
 * Also, person and org should not trigger a change to addresses (only from address to person or org)
 */

/**
 * If an address is changed, we update the favorite zip code of the parent (which is a person or organization)
 * and rebuild the address-directory projection. favEmail/favPhone are no longer replicated
 * (spec 1.19 Phase 4 strip) — contact data is served by the projection.
 * THIS UPDATES PERSON or ORG (AND TRIGGERS onPersonChange/onOrgChange) - be cautious about circular updates!
 *
 * Every replica is derived from the parent's LIVE vault contents (getActiveAddresses),
 * never from the changed document alone:
 *  - deleting an address is a SOFT delete (isArchived), so the changed doc still carries
 *    its old value — reading it directly would leave the replica behind forever;
 *  - a person can end up with more than one doc of a scalar channel, and the last doc
 *    written must not silently win over the others.
 * Both parents are processed when a write moves an address to a different parentKey,
 * so the old parent does not keep a stale zip code and directory entry.
 */
/** Retries of an onAddressChange event stop after this age (Eventarc would otherwise retry for 24 h). */
const MAX_ADDRESS_EVENT_AGE_MS = 60 * 60 * 1000;

export const onAddressChange = onDocumentWritten(
  {
    document: `${AddressCollection}/{addressId}`,
    region: 'europe-west6',
    // Sizing (2026-11-21): loading the functions bundle alone takes ~215 MiB RSS, so at the
    // 256 MiB default a burst of ~10 address writes — one instance takes them all at the
    // default concurrency of 80 — OOM-killed the instance (vCard fix in bka, 6 + 11 writes).
    // 512 MiB leaves real headroom; concurrency 10 bounds the per-instance load and lets a
    // bigger burst scale out instead (maxInstances 5 from setGlobalOptions).
    memory: '512MiB',
    concurrency: 10,
    // retry: an instance crash (OOM, timeout) or a transient Firestore error left the
    // address-directory and the person replicas stale with no signal. A replay is safe:
    // every write below is derived from the parent's LIVE addresses and read-compared
    // (owner name, favorites, zip code, birth year) or idempotently overwritten
    // (writeAddressDirectory), so a retried event only catches up, never double-applies.
    retry: true,
  },
  async (event) => {
    const addressId = event.params.addressId;
    // bound the retries: a deterministic failure must not retry for Eventarc's full day
    const ageMs = Date.now() - Date.parse(event.time);
    if (ageMs > MAX_ADDRESS_EVENT_AGE_MS) {
      logger.error(`address ${addressId}: giving up on an event from ${event.time} after retries — replicas may be stale, run writeAddressDirectory for its parent`);
      return;
    }
    logger.info(`address ${addressId} has changed`);
    try {
      const before = event.data?.before.data() as AddressModel | undefined;
      const after = event.data?.after.data() as AddressModel | undefined;

      // the channels touched by this write: `before` catches a channel change away from
      // dob/dod (and an archive, where the channel is unchanged but the value is gone)
      const touchedChannels = new Set([before?.addressChannel, after?.addressChannel].filter(Boolean));
      const parentKeys = [...new Set([before?.parentKey, after?.parentKey].filter((key): key is string => !!key))];

      // Stamp the owner's name into the search index so the admin address list —
      // which groups its rows by owner — is searchable by owner. Only the client
      // can build the value segments (formatIban lives in an Angular lib), so it
      // writes those and we own `o:` alone. Writing back into `addresses` retriggers
      // this function; syncAddressOwnerName read-compares and the second pass is a
      // no-op, exactly like demoteFavorites below.
      if (after) {
        await syncAddressOwnerName(db(), addressId, after);
      }
      // …and skip the rest on the invocation that write-back caused: no replication
      // target derives from `index` (nor from `collectedBy`, which the provenance
      // backfill writes), so there is nothing left to sync.
      if (before && after && isIndexOnlyChange(before, after)) {
        logger.debug(`address ${addressId}: index/collectedBy-only change, skipping replication`);
        return;
      }

      // A new address of a person or org the operator (bka) holds goes to the operator too. Before the
      // merge, which reads the live rows and so carries the tenant over to the surviving one.
      if (!before && event.data?.after) {
        try {
          await shareAddressWithOperator(db(), event.data.after as QueryDocumentSnapshot);
        } catch (error) {
          logger.error(`Error sharing address ${addressId} with the operator:`, { error });
        }
      }
      // The club changed or deleted a value the operator only received: archive the operator's leftover.
      if (isLeftoverOperatorRow(before, after) && event.data?.after) {
        await event.data.after.ref.update({ isArchived: true, isFavorite: false });
        logger.info(`address ${addressId}: archived, the club that entered it has left the row`);
        return; // the archive write runs this function again and refreshes the replicas
      }

      // spec 1.193 §5.2: a tenant that saved a value this person already has reuses the existing
      // row: merge the duplicates (tenants/collectedBy union, losers deleted). The deletes
      // re-trigger this function for the losers; the replica loop below still runs for this
      // event. A failure is logged and must not stop the replication.
      let preferredOkey = addressId;
      let ownRowDeleted = false;
      if (shouldMergeOnWrite(before, after) && after) {
        try {
          const merged = await mergeDuplicateAddresses(db(), after.parentKey, addressIdentity(after)!, addressId);
          if (merged?.deleted.includes(addressId)) {
            preferredOkey = merged.survivorKey;
            ownRowDeleted = true;
          }
        } catch (error) {
          logger.error(`Error merging duplicates of address ${addressId}:`, { error });
        }
      }

      // spec 1.164 §7.4: heal a postal row written by an old client (link it to the address
      // register, or relink a corrected snapshot) and keep its tenants equal to the parent's.
      // Runs before the replica derivation so getActiveAddresses below reads the healed row.
      // The heal write re-triggers this function; healDecision then answers 'none'.
      // A failure is logged and must not stop the replication below.
      if (!ownRowDeleted && after?.addressChannel === 'postal' && event.data?.after) {
        try {
          const parentTenants = await getParentTenants(after.parentKey) ?? after.tenants ?? [];
          const row = { ...after, okey: addressId } as AddressModel;
          const action = healDecision(before, row, parentTenants);
          await healResidence(db(), event.data.after.ref, row, action, parentTenants);
        } catch (error) {
          logger.error(`Error healing residence ${addressId}:`, { error });
        }
      }

      for (const parentKey of parentKeys) {
        const addresses = await getActiveAddresses(db(), parentKey);
        // enforce ONE favorite per channel before anything derives from the list:
        // demoteFavorites mutates `addresses`, so the zip code and the projection below
        // are both computed from the corrected state in this same pass.
        await demoteFavorites(db(), addresses, preferredOkey);
        await updateFavoriteZipCode(db(), parentKey, addresses);
        // spec 1.19 Phase 4: keep the address-directory projection in sync.
        // Writes only address-directory (no trigger on it) — no recursion.
        await writeAddressDirectory(db(), parentKey);

        if (!parentKey.startsWith('person.')) continue;
        const personId = parentKey.substring('person.'.length);
        if (touchedChannels.has('dob')) {
          await syncBirthYearReplicas(db(), personId, addresses);
        }
        if (touchedChannels.has('dod')) {
          await syncDateOfDeathReplicas(db(), personId, addresses);
        }
      }
    }
    catch (error) {
      logger.error(`Error updating address ${addressId}:`, { error });
      throw error; // retried (retry: true above); a replay re-derives everything from live state
    }
  }
);

/**
 * If a tenant changes its AppConfig privacy floors, the address-directory projections
 * of that tenant have to be recomputed: the floors are inputs to the projection, so
 * without this a tightened `showEmail` would not reach members until each parent's next
 * address write. Only the floors that actually feed the projection are diffed (derived
 * from CHANNEL_PRIVACY_INPUTS so the list cannot drift) — app-config is written for many
 * other reasons and a full rebuild is expensive.
 * THIS ONLY WRITES address-directory (no trigger on it) - no recursion.
 */
const PROJECTION_TENANT_FLOORS = [...new Set(
  Object.values(CHANNEL_PRIVACY_INPUTS).map((input) => input.tenantFloor).filter((floor): floor is keyof PrivacySettings => !!floor)
)];

export const onAppConfigChange = onDocumentWritten(
  {
    document: `${AppConfigCollection}/{tenantId}`,
    region: 'europe-west6',
    timeoutSeconds: 540,
  },
  async (event) => {
    const tenantId = event.params.tenantId;
    const before = event.data?.before.data();
    const after = event.data?.after.data();
    if (!after) return; // config deleted: the projections are cleaned up per parent

    const floorsChanged = !before || PROJECTION_TENANT_FLOORS.some((floor) => before[floor] !== after[floor]);
    if (!floorsChanged) return;

    logger.info(`app-config ${tenantId}: privacy floors changed — rebuilding the address directory`);
    try {
      const result = await rebuildDirectoryForTenant(db(), tenantId);
      logger.info(`Rebuilt address directory for tenant ${tenantId}`, result);
    } catch (error) {
      logger.error(`Error rebuilding address directory for tenant ${tenantId}:`, { error });
    }
  }
);

/**
 * If a resource is changed, we update all its relationships.
 * THIS UPDATES OWNERSHIP, RESERVATION - be cautious about circular updates!
 */ 
export const onResourceChange = onDocumentWritten(
  {
    document: `${ResourceCollection}/{resourceId}`,
    region: 'europe-west6'
  }, 
  async (event) => {
    const resourceId = event.params.resourceId;
    logger.info(`resource ${resourceId} has changed`);

    try {
      const resource = event.data?.after.data();
      if (resource) {
        // ownerships store the resource on flat resourceName/resourceType/resourceSubType fields
        const newOwnershipData = {
          resourceName: resource.name,
          resourceType: resource.type,
          resourceSubType: resource.subType,
        };
        // synchronize the ownerships (resource objects only; an account may share this key)
        const ownerships = await getAllOwnershipsOfResource(db(), resourceId, 'resource')
        for (const ownership of ownerships) {
          if (hasChanged(ownership, newOwnershipData)) {
            const ownershipRef = db().doc(`${OwnershipCollection}/${ownership.okey}`);
            await ownershipRef.update(newOwnershipData);
            logger.info(`Successfully updated ownership ${ownership.okey} for resource ${resourceId}`);
          }
        }

        // reservations store the resource as a nested `resource` AvatarInfo map (dot-notation update)
        const newReservationData = {
          'resource.name2': resource.name,
          'resource.type': resource.type,
          'resource.subType': resource.subType,
        };
        // synchronize the reservations (resource objects only; an account may share this key)
        const reservations = await getAllReservationsOfResource(db(), resourceId, 'resource');
        for (const reservation of reservations) {
          if (hasChanged(reservation, newReservationData)) {
            const resRef = db().doc(`${ReservationCollection}/${reservation.okey}`);
            await resRef.update(newReservationData);
            logger.info(`Successfully updated reservation ${reservation.okey} for resource ${resourceId} (resource)`);
          }
        }
      } else {
        logger.warn(`Resource ${resourceId} does not exist or has been deleted.`);
      }
    } catch (error) {
      logger.error(`Error updating resource ${resourceId}:`, { error });
    }
  }
);

/**
 * If a person is changed, we update all of its relationships.
 * THIS UPDATES OWNERSHIP, MEMBERSHIP, PERSONALRELS, WORKINGRELS, RESERVATION - be cautious about circular updates!
 */
export const onPersonChange = onDocumentWritten(
  {
    document: `${PersonCollection}/{personId}`,
    region: 'europe-west6'
  }, 
  async (event) => {
    const personId = event.params.personId;
    logger.info(`person ${personId} has changed`);
    await shareNewSubject('person', personId, event.data);

    const before = event.data?.before.data();
    const person = event.data?.after.data();

    // spec 1.19 Phase 4: the address-directory projection depends on the person's
    // usage* preferences and tenants — rebuild it when those change (or the person
    // is created/deleted). Diff first: person writes are frequent, projections are not.
    const privacyInputs = ['usageEmail', 'usagePhone', 'usagePostalAddress', 'usageDateOfBirth', 'tenants'];
    const privacyChanged = !before || !person
      || privacyInputs.some((f) => JSON.stringify(before[f] ?? null) !== JSON.stringify(person[f] ?? null));
    if (privacyChanged) {
      try {
        await writeAddressDirectory(db(), `person.${personId}`);
      } catch (error) {
        logger.error(`Error rebuilding address directory for person ${personId}:`, { error });
      }
    }

    // spec 1.164 G5: postal residences carry the person's tenants — a gained club sees them,
    // a removed club loses them (history included). Each residence write re-triggers
    // onAddressChange, which rebuilds the projection.
    if (before && person && tenantsChanged(before, person) && Array.isArray(person['tenants'])) {
      try {
        await syncResidenceTenants(db(), `person.${personId}`, person['tenants']);
      } catch (error) {
        logger.error(`Error syncing residence tenants of person ${personId}:`, { error });
      }
    }

    if (!person) {
      logger.warn(`Person ${personId} does not exist or has been deleted.`);
      // the projection was already cleaned above; the vault itself has no other reaper.
      // Only a HARD delete gets here — the app archives persons (see reapDeletedPerson).
      try {
        await reapDeletedPerson(db(), personId);
      } catch (error) {
        logger.error(`Error reaping the vault of deleted person ${personId}:`, { error });
      }
      return;
    }
    const source = `person ${personId}`;

    // A rename stales the `o:` segment of every one of this person's address
    // indexes — they would silently drop out of an owner-name search until the
    // next write to each address. Diff first: person writes are frequent.
    if (!before || before.firstName !== person.firstName || before.lastName !== person.lastName) {
      try {
        await syncOwnerNameOnAddresses(db(), `person.${personId}`);
      } catch (error) {
        logger.error(`Error refreshing the address index owner name of person ${personId}:`, { error });
      }
    }

    // Each relation type is synced independently. A failure in one (e.g. a missing
    // index) is logged but must NOT prevent the others from being updated.

    // synchronize the ownerships
    await syncRelations('ownership', source, OwnershipCollection,
      await fetchRelations('ownerships', source, () => getAllOwnershipsOfOwner(db(), personId, 'person')),
      {
        ownerName1: person.firstName,
        ownerName2: person.lastName,
        ownerType: person.gender
      });

    // synchronize the memberships
    await syncRelations('membership', source, MembershipCollection,
      await fetchRelations('memberships', source, () => getAllMembershipsOfMember(db(), personId, 'person')),
      {
        memberName1: person.firstName,
        memberName2: person.lastName,
        memberType: person.gender,
        // memberBirthYear and memberIsDeceased are NOT synced here: person.dateOfBirth
        // and person.dateOfDeath were stripped (spec 1.19 Phase 4) — the vault dob/dod
        // addresses sync both replicas via onAddressChange.
        memberZipCode: person.favZipCode,
        memberBexioId: person.bexioId,
      });

    // synchronize the personalRels (by subject)
    await syncRelations('personalRel (subject)', source, PersonalRelCollection,
      await fetchRelations('personalRels (subject)', source, () => getAllPersonalRelsOfSubject(db(), personId)),
      {
        subjectFirstName: person.firstName,
        subjectLastName: person.lastName,
        subjectGender: person.gender
      });

    // synchronize the personalRels (by object)
    await syncRelations('personalRel (object)', source, PersonalRelCollection,
      await fetchRelations('personalRels (object)', source, () => getAllPersonalRelsOfObject(db(), personId)),
      {
        objectFirstName: person.firstName,
        objectLastName: person.lastName,
        objectGender: person.gender
      });

    // synchronize the workRels (by subject)
    await syncRelations('workingRel (subject)', source, WorkrelCollection,
      await fetchRelations('workingRels (subject)', source, () => getAllWorkrelsOfSubject(db(), personId, 'person')),
      {
        subjectName1: person.firstName,
        subjectName2: person.lastName,
        subjectType: person.gender
      });

    // synchronize the reservations (by reserver) — reserver is a nested AvatarInfo map (dot-notation update)
    await syncRelations('reservation (reserver)', source, ReservationCollection,
      await fetchRelations('reservations (reserver)', source, () => getAllReservationsOfReserver(db(), personId, 'person')),
      {
        'reserver.name1': person.firstName,
        'reserver.name2': person.lastName,
        'reserver.type': person.gender,
      });
  }
);

/**
 * If an organization is changed, we update all its relationships.
 * THIS UPDATES OWNERSHIP, MEMBERSHIP, WORKINGRELS, RESERVATION - be cautious about circular updates!
 */
export const onOrgChange = onDocumentWritten(
  {
    document: `${OrgCollection}/{orgId}`,
    region: 'europe-west6'
  },
  async (event) => {
    const orgId = event.params.orgId;
    logger.info(`org ${orgId} has changed`);
    await shareNewSubject('org', orgId, event.data);

    // spec 1.19 Phase 4: org projections depend on the org's tenants — rebuild on
    // tenants change and clean up on deletion (org contact channels are public,
    // so no per-org preference inputs exist).
    const beforeOrg = event.data?.before.data();
    const afterOrg = event.data?.after.data();
    const orgTenantsChanged = !beforeOrg || !afterOrg || tenantsChanged(beforeOrg, afterOrg);
    if (orgTenantsChanged) {
      try {
        await writeAddressDirectory(db(), `org.${orgId}`);
      } catch (error) {
        logger.error(`Error rebuilding address directory for org ${orgId}:`, { error });
      }
    }

    // spec 1.164 G5: same as onPersonChange — postal residences carry the org's tenants.
    if (beforeOrg && afterOrg && tenantsChanged(beforeOrg, afterOrg) && Array.isArray(afterOrg['tenants'])) {
      try {
        await syncResidenceTenants(db(), `org.${orgId}`, afterOrg['tenants']);
      } catch (error) {
        logger.error(`Error syncing residence tenants of org ${orgId}:`, { error });
      }
    }

    // a rename stales the `o:` segment of every address index of this org —
    // same rationale as onPersonChange.
    if (afterOrg && (!beforeOrg || beforeOrg['name'] !== afterOrg['name'])) {
      try {
        await syncOwnerNameOnAddresses(db(), `org.${orgId}`);
      } catch (error) {
        logger.error(`Error refreshing the address index owner name of org ${orgId}:`, { error });
      }
    }

    try {
      const org = event.data?.after.data();
      if (org) {

        // synchronize the ownerships
        const newOwner = {
          ownerName1: '',
          ownerName2: org.name,
          ownerType: org.type
        };
        const ownerships = await getAllOwnershipsOfOwner(db(), orgId, 'org');
        for (const ownership of ownerships) {
          if (hasChanged(ownership, newOwner)) {
            const ownershipRef = db().doc(`${OwnershipCollection}/${ownership.okey}`);
            await ownershipRef.update(newOwner);
            logger.info(`Successfully updated ownership ${ownership.okey} for org ${orgId} (owner)`);
          }
        }

        // synchronize the memberships of the member org
        const newMember = {
          memberName1: '',
          memberName2: org.name,
          memberType: org.type,
          memberIsDeceased: (org.dateOfLiquidation ?? '').length > 0,
          memberDeathYear: getStoreDateYear(org.dateOfLiquidation),
          memberZipCode: org.favZipCode,
          memberBexioId: org.bexioId
        };
        const memberships = await getAllMembershipsOfMember(db(), orgId, 'org');
        for (const membership of memberships) {
          if (hasChanged(membership, newMember)) {
            const membershipRef = db().doc(`${MembershipCollection}/${membership.okey}`);
            await membershipRef.update(newMember);
            logger.info(`Successfully updated membership ${membership.okey} for org ${orgId} (member)`);
          }
        }

        // synchronize the membership org (org objects only; a group may share this key)
        const memberOrgs = await getAllMembershipsOfOrg(db(), orgId, 'org');
        for (const membership of memberOrgs) {
          if (membership.orgName !== org.name) {
            const membershipRef = db().doc(`${MembershipCollection}/${membership.okey}`);
            await membershipRef.update({
              orgName: org.name,
            });
            logger.info(`Successfully updated membership ${membership.okey} for org ${orgId} (org)`);
          }
        }

        // synchronize the workingRels (by object)
        const workRels = await getAllWorkrelsOfObject(db(), orgId);
        for (const workRel of workRels) {
          if (workRel.objectName !== org.name || workRel.objectType !== org.type) {
            const workRelRef = db().doc(`${WorkrelCollection}/${workRel.okey}`);
            await workRelRef.update({
              objectName: org.name,
              objectType: org.type,
            });
            logger.info(`Successfully updated workingRel ${workRel.okey} for org ${orgId} (object)`);
          }
        }

        // synchronize the reservations where this org is the reserver
        // (reserver is a nested AvatarInfo map; for an org name1 is empty, name2 holds the name)
        const newReserver = {
          'reserver.name1': '',
          'reserver.name2': org.name,
          'reserver.type': org.type,
        };
        const orgReservations = await getAllReservationsOfReserver(db(), orgId, 'org');
        for (const reservation of orgReservations) {
          if (hasChanged(reservation, newReserver)) {
            const resRef = db().doc(`${ReservationCollection}/${reservation.okey}`);
            await resRef.update(newReserver);
            logger.info(`Successfully updated reservation ${reservation.okey} for org ${orgId} (reserver)`);
          }
        }
      } else {
        logger.warn(`Org ${orgId} does not exist or has been deleted.`);
      }
    } catch (error) {
      logger.error(`Error updating org ${orgId}:`, { error });
    }
  }
);

/**
 * If a group is changed, we update all its relationships.
 * THIS UPDATES MEMBERSHIP - be cautious about circular updates!
 */
export async function handleGroupChange(event: GroupWrittenEvent): Promise<void> {
  const groupId = event.params.groupId;
  logger.info(`group ${groupId} has changed`);

  try {
    const group = event.data?.after.data();
    if (group) {

      // synchronize the memberships of the member group
      const newMember = {
        memberName1: '',
        memberName2: group.name,
        memberIsDeceased: false,
        memberDeathYear: '',
        memberZipCode: '',
        memberBexioId: ''
      };
      const memberships = await getAllMembershipsOfMember(db(), groupId, 'group');
      for (const membership of memberships) {
        if (hasChanged(membership, newMember)) {
          const membershipRef = db().doc(`${MembershipCollection}/${membership.okey}`);
          await membershipRef.update(newMember);
          logger.info(`Successfully updated membership ${membership.okey} for group ${groupId} (member)`);
        }
      }

      // synchronize the membership group (group objects only; an org may share this key)
      const memberOrgs = await getAllMembershipsOfOrg(db(), groupId, 'group');
      for (const membership of memberOrgs) {
        if (membership.orgName !== group.name) {
          const membershipRef = db().doc(`${MembershipCollection}/${membership.okey}`);
          await membershipRef.update({
            orgName: group.name,
          });
          logger.info(`Successfully updated membership ${membership.okey} for group ${groupId} (org)`);
        }
      }
    } else {
      logger.warn(`Org ${groupId} does not exist or has been deleted.`);
    }
  } catch (error) {
    logger.error(`Error updating org ${groupId}:`, { error });
  }
}
