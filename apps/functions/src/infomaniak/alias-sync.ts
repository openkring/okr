// Idempotent sync of one responsibility's role address (e.g. praesident@club.ch) to an Infomaniak mail redirection
// (spec 1.186 §5.1). Reads the provider state first and sends only the difference; targets are recomputed on every
// run and never stored (only their hash).
import type { Firestore } from 'firebase-admin/firestore';
import { type MailAliasError, MailAliasCollection, MailAliasModel, type ResponsibilityModel, mailAliasDocId } from '@okr/shared-models';
import { isReservedLocalPart, isValidAt, isValidLocalPart, splitAddress } from '@okr/shared-util-core';
import { currentHolder, resolveTargets, type TargetReader, targetsHash } from './alias-targets';
import { type InfomaniakClient, InfomaniakError, type ProviderRedirection } from './infomaniak-client';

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
  const fail = (error: MailAliasError, errorDetail: string): Promise<MailAliasModel> =>
    save(Object.assign(base(), { state: 'error' as const, error, errorDetail, unconfirmedCount: 0 }));
  const done = (state: 'disabled' | 'active' | 'unconfirmed', hash: string, unconfirmedCount: number): MailAliasModel => {
    const row = Object.assign(base(), { address, localPart, domain, state, targetsHash: hash, errorDetail: '', unconfirmedCount });
    delete row.error;
    return row;
  };

  try {
    // rule 1: the source no longer wants an alias (R2)
    const wanted = r.hasManagedAlias && !r.isArchived && isValidAt(r.validFrom, r.validTo, today);
    if (!wanted) {
      if (providerId !== '') {
        if (!mailHostingId) return await fail('no-mail-hosting', 'no mail hosting to remove the redirection from');
        await client.deleteRedirection(mailHostingId, providerId);
        providerId = '';
      }
      const row = done('disabled', '', 0);
      return existing ? await save(row) : row;
    }

    // rule 2: the tenant has no mail hosting
    if (!mailHostingId || !emailDomain) return await fail('no-mail-hosting', '');

    // rule 3 (+ R3): the address must be a valid, non-reserved address on the tenant's domain
    const problem = addressProblem(localPart, domain, emailDomain);
    if (problem) return await fail('provider', problem);

    // rule 1 (holder-less) and rule 4: no target → no redirection (R2, R4)
    const targets = await resolveTargets(deps.reader, currentHolder(r, today), tenantId, today);
    if (targets.length === 0) {
      if (providerId !== '') {
        await client.deleteRedirection(mailHostingId, providerId);
        providerId = '';
      }
      return await fail('no-target', '');
    }
    const hash = targetsHash(targets);

    // rule 5: a changed address replaces the redirection
    if (existing && providerId !== '' && existing.address !== address) {
      await client.deleteRedirection(mailHostingId, providerId);
      providerId = '';
    }

    // rule 6: nothing changed since the last successful sync
    if (existing && providerId !== '' && existing.targetsHash === hash && existing.state !== 'error' && existing.state !== 'disabled') {
      return existing;
    }

    // rule 7: read the provider state, then create or replace the target list (R4)
    const listed = await client.listRedirections(mailHostingId);
    let current: ProviderRedirection | undefined =
      (providerId !== '' ? listed.find((x) => x.id === providerId) : undefined) ??
      listed.find((x) => x.address.toLowerCase() === address);
    let unconfirmed: number;
    if (!current) {
      providerId = '';
      current = await client.createRedirection(mailHostingId, localPart, targets);
      providerId = current.id;
      unconfirmed = current.targets.filter((t) => !t.confirmed).length;
    } else {
      providerId = current.id;
      const confirmed = new Set(current.targets.filter((t) => t.confirmed).map((t) => t.email.toLowerCase()));
      if (!sameList(lowerSorted(current.targets.map((t) => t.email)), targets)) {
        await client.setTargets(mailHostingId, current.id, targets);
      }
      unconfirmed = targets.filter((t) => !confirmed.has(t)).length;
    }

    // rule 8
    return await save(done(unconfirmed > 0 ? 'unconfirmed' : 'active', hash, unconfirmed));
  } catch (e) {
    if (!(e instanceof InfomaniakError)) throw e;
    // rule 9
    const row = await fail(e.conflict ? 'address-taken' : 'provider', e.message);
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
