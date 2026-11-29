// Idempotent sync of one responsibility's role address (e.g. praesident@club.ch) to an Infomaniak mail redirection
// (spec 1.186 §5.1). Reads the provider state first and sends only the difference; targets are recomputed on every
// run and never stored (only their hash).
import type { Firestore } from 'firebase-admin/firestore';
import { type MailAliasError, MailAliasCollection, MailAliasModel, type ResponsibilityModel, mailAliasDocId } from '@okr/shared-models';
import { isReservedLocalPart, isValidAt, isValidLocalPart, splitAddress } from '@okr/shared-util-core';
import { currentHolder, resolveTargets, type TargetReader, targetsHash } from './alias-targets';
import { describeError, type InfomaniakClient, InfomaniakError, type ProviderRedirection } from './infomaniak-client';

export interface AliasStore {
  read(docId: string): Promise<MailAliasModel | undefined>;
  write(docId: string, row: MailAliasModel): Promise<void>;
}

export interface SyncDeps {
  client: InfomaniakClient;
  reader: TargetReader;
  store: AliasStore;
  mailHostingId: string;
  emailDomain: string;
  /** StoreDate (yyyymmdd) */
  today: string;
  /** ISO timestamp written to `lastSyncAt` */
  now: string;
}

const lowerSorted = (emails: string[]): string[] => emails.map((e) => e.toLowerCase()).sort();
const sameList = (a: string[], b: string[]): boolean => a.length === b.length && a.every((v, i) => v === b[i]);

/** Why the role address cannot be used, or undefined when it can. */
function addressProblem(localPart: string, domain: string, emailDomain: string): string | undefined {
  if (domain !== emailDomain) return `domain ${domain || '(none)'} is not the tenant mail domain ${emailDomain}`;
  if (!isValidLocalPart(localPart)) return `local part ${localPart || '(empty)'} is not valid`;
  if (isReservedLocalPart(localPart)) return `local part ${localPart} is reserved`;
  return undefined;
}

/**
 * Brings the provider redirection of `r` in line with who holds the role today and records the outcome in
 * `mailAliases/{docId}`. Provider errors end up in the row; only `retryable` ones are rethrown (after the row is
 * written) so a sweep can stop.
 */
export async function syncResponsibilityAlias(deps: SyncDeps, r: ResponsibilityModel): Promise<MailAliasModel> {
  const { client, store, mailHostingId, today, now } = deps;
  const emailDomain = deps.emailDomain.trim().toLowerCase();
  const sourceKey = `responsibility.${r.okey}`;
  const docId = mailAliasDocId(sourceKey);
  const existing = await store.read(docId);
  const tenantId = r.tenants[0] ?? '';

  // defense in depth: a redirection tracked under another tenant is never touched with this tenant's hosting (R11)
  if (existing && existing.providerId !== '' && !(existing.tenants.length === 1 && existing.tenants[0] === tenantId)) {
    const kept = Object.assign(new MailAliasModel(''), existing, { state: 'error' as const, error: 'provider' as const, errorDetail: 'tenant mismatch', lastSyncAt: now });
    await store.write(docId, kept);
    return kept;
  }

  const address = r.email.trim().toLowerCase();
  const { localPart, domain } = splitAddress(address);
  let providerId = existing?.providerId ?? '';

  const base = (): MailAliasModel => {
    const row = Object.assign(new MailAliasModel(tenantId), existing ?? {});
    // While an old redirection is still tracked, its address stays on the row so a later run can replace it.
    const keepOld = !!existing && providerId !== '' && existing.address !== '';
    return Object.assign(row, {
      okey: docId, tenants: [...r.tenants], sourceKey, kind: 'redirection' as const, providerId,
      address: keepOld ? existing.address : address,
      localPart: keepOld ? existing.localPart : localPart,
      domain: keepOld ? existing.domain : domain,
      lastSyncAt: now,
    });
  };
  const save = async (row: MailAliasModel): Promise<MailAliasModel> => {
    await store.write(docId, row);
    return row;
  };
  const fail = (error: MailAliasError, errorDetail: string): Promise<MailAliasModel> => {
    const row = Object.assign(base(), { state: 'error' as const, error, errorDetail, unconfirmedCount: 0 });
    if (providerId === '') row.targetsHash = '';
    return save(row);
  };
  /**
   * Written right before a create with the hash of the targets about to be sent, so a create whose outcome is unknown
   * can be recognised later as our own (R8, R8b).
   */
  const pending = (hash: string, errorDetail: string): MailAliasModel => {
    const row = Object.assign(base(), { address, localPart, domain, providerId: '', state: 'pending' as const, targetsHash: hash, errorDetail, unconfirmedCount: 0 });
    delete row.error;
    return row;
  };
  const done = (state: 'disabled' | 'active' | 'unconfirmed', hash: string, unconfirmedCount: number): MailAliasModel => {
    const row = Object.assign(base(), { address, localPart, domain, state, targetsHash: hash, errorDetail: '', unconfirmedCount });
    delete row.error;
    return row;
  };

  // A pending row without providerId may stand for a create that reached the provider but was never recorded (R8b).
  // Only a redirection on that row's address whose targets hash to the row's targetsHash counts as ours.
  const lostCandidate = !!existing && existing.state === 'pending' && existing.providerId === '' && existing.address !== '';
  let lostResolved = !lostCandidate;
  const isOwnLostCreate = (x: ProviderRedirection): boolean =>
    lostCandidate && x.address.toLowerCase() === existing.address && targetsHash(x.targets.map((t) => t.email)) === existing.targetsHash;
  /** On every exit that does not adopt the lost create: remove it so it does not keep forwarding. */
  const removeLostCreate = async (): Promise<void> => {
    if (lostResolved || !mailHostingId) return;
    const lost = (await client.listRedirections(mailHostingId)).find(isOwnLostCreate);
    if (lost) await client.deleteRedirection(mailHostingId, lost.id);
    lostResolved = true;
  };

  let creating = false;
  let sentHash = '';
  try {
    // rule 1: the source no longer wants an alias (R2)
    const wanted = r.hasManagedAlias && !r.isArchived && isValidAt(r.validFrom, r.validTo, today);
    if (!wanted) {
      if (existing?.state === 'disabled' && providerId === '') return existing;
      if (providerId !== '') {
        if (!mailHostingId) return await fail('no-mail-hosting', 'no mail hosting to remove the redirection from');
        await client.deleteRedirection(mailHostingId, providerId);
        providerId = '';
      }
      await removeLostCreate();
      const row = done('disabled', '', 0);
      return existing ? await save(row) : row;
    }

    // rule 2: the tenant has no mail hosting
    if (!mailHostingId || !emailDomain) return await fail('no-mail-hosting', '');

    // rule 3 (+ R3, R7): the address must be a valid, non-reserved address on the tenant's domain; a tracked old
    // redirection is removed so it does not keep forwarding
    const problem = addressProblem(localPart, domain, emailDomain);
    if (problem) {
      if (providerId !== '') {
        await client.deleteRedirection(mailHostingId, providerId);
        providerId = '';
      }
      await removeLostCreate();
      return await fail('provider', problem);
    }

    // rule 1 (holder-less) and rule 4: no target → no redirection (R2, R4)
    // a holder whose own favourite address is the role address would make the redirection loop back onto itself
    const targets = (await resolveTargets(deps.reader, currentHolder(r, today), tenantId, today)).filter((t) => t !== address);
    if (targets.length === 0) {
      if (providerId !== '') {
        await client.deleteRedirection(mailHostingId, providerId);
        providerId = '';
      }
      await removeLostCreate();
      return await fail('no-target', '');
    }
    const hash = targetsHash(targets);

    // rule 5: a changed address replaces the redirection
    if (existing && existing.address !== address) {
      if (providerId !== '') {
        await client.deleteRedirection(mailHostingId, providerId);
        providerId = '';
      }
      await removeLostCreate();
    }

    // rule 6: nothing changed and every target confirmed. An `unconfirmed` row reads the provider below to refresh
    // its confirmation count; with the targets unchanged that makes no write call.
    if (existing && providerId !== '' && existing.targetsHash === hash && existing.state === 'active') {
      return existing;
    }

    // rule 7: read the provider state, then create or replace the target list (R4). The redirection is found only by
    // the stored providerId (R6); one with the same address is never touched unless it is our own lost create (R8b).
    const listed = await client.listRedirections(mailHostingId);
    let current: ProviderRedirection | undefined = providerId !== '' ? listed.find((x) => x.id === providerId) : undefined;
    let unconfirmed: number;
    if (!current) {
      providerId = '';
      const sameAddress = listed.find((x) => x.address.toLowerCase() === address);
      if (sameAddress && !lostResolved && isOwnLostCreate(sameAddress)) {
        current = sameAddress;
        providerId = current.id;
      } else if (sameAddress) {
        lostResolved = true;
        return await fail('address-taken', `${address} already exists at Infomaniak and is not managed here; delete that redirection at Infomaniak to let the sync create it`);
      }
      lostResolved = true;
    }
    if (!current) {
      sentHash = hash;
      await store.write(docId, pending(hash, ''));
      creating = true;
      current = await client.createRedirection(mailHostingId, localPart, targets);
      creating = false;
      providerId = current.id;
      unconfirmed = current.targets.filter((t) => !t.confirmed).length;
    } else {
      const confirmed = new Set(current.targets.filter((t) => t.confirmed).map((t) => t.email.toLowerCase()));
      if (!sameList(lowerSorted(current.targets.map((t) => t.email)), targets)) {
        await client.setTargets(mailHostingId, current.id, targets);
      }
      unconfirmed = targets.filter((t) => !confirmed.has(t)).length;
    }

    // rule 8
    return await save(done(unconfirmed > 0 ? 'unconfirmed' : 'active', hash, unconfirmed));
  } catch (e) {
    // anything else (a reader or store failure, or a non-provider error from the create) leaves the row as last
    // written: a create attempt therefore stays `pending`
    if (!(e instanceof InfomaniakError)) throw e;
    // the provider text can echo a target address, so errorDetail only ever carries status and kind (describeError)
    const detail = describeError(e);
    // the create reached the provider (or may have) but its result is unknown: stays `pending` for the next run (R8)
    if (creating && e.unknownOutcome) {
      await save(pending(sentHash, detail));
      throw e;
    }
    // a concurrent run won the create: keep its row instead of overwriting it with address-taken
    if (creating && e.conflict) {
      const fresh = await store.read(docId);
      if (fresh && fresh.providerId !== '' && fresh.address === address) return fresh;
    }
    // a provider error before the lost create was resolved keeps the row `pending`, so it is not forgotten
    if (!lostResolved && existing) {
      const kept = await save(Object.assign(new MailAliasModel(tenantId), existing, { lastSyncAt: now, errorDetail: detail }));
      if (e.retryable) throw e;
      return kept;
    }
    // rule 9
    const row = await fail(e.conflict ? 'address-taken' : 'provider', detail);
    if (e.retryable) throw e;
    return row;
  }
}

/** `mailAliases/{docId}`; `okey` is the doc id and is not stored, undefined fields are dropped. */
export function firestoreAliasStore(db: Firestore): AliasStore {
  const col = () => db.collection(MailAliasCollection);
  return {
    async read(docId) {
      const snap = await col().doc(docId).get();
      if (!snap.exists) return undefined;
      return Object.assign(new MailAliasModel(''), snap.data(), { okey: docId });
    },
    async write(docId, row) {
      const data: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(row)) {
        if (k !== 'okey' && v !== undefined) data[k] = v;
      }
      await col().doc(docId).set(data);
    },
  };
}
