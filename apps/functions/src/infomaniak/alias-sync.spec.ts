import { describe, expect, it } from 'vitest';
import { type AvatarInfo, MailAliasModel, ResponsibilityModel } from '@okr/shared-models';
import type { Firestore } from 'firebase-admin/firestore';
import { type AliasStore, firestoreAliasStore, type SyncDeps, syncResponsibilityAlias } from './alias-sync';
import { targetsHash, type TargetReader } from './alias-targets';
import { type InfomaniakClient, InfomaniakError, type ProviderRedirection } from './infomaniak-client';

const TODAY = '20261129';
const NOW = '2026-11-29T03:00:00.000Z';
const HOSTING = '4711';
const DOMAIN = 'club.ch';
const DOC_ID = 'responsibility_r1';

const avatar = (key: string): AvatarInfo => ({ key, name1: '', name2: '', modelType: 'person', type: '', subType: '', label: '' });

const role = (patch: Partial<ResponsibilityModel> = {}): ResponsibilityModel =>
  Object.assign(new ResponsibilityModel('t'), {
    okey: 'r1', name: 'Präsident', email: 'praesident@club.ch', hasManagedAlias: true, responsibleAvatar: avatar('anna'),
  }, patch);

const row = (patch: Partial<MailAliasModel> = {}): MailAliasModel =>
  Object.assign(new MailAliasModel('t'), {
    okey: DOC_ID, address: 'praesident@club.ch', localPart: 'praesident', domain: DOMAIN, sourceKey: 'responsibility.r1',
    providerId: 'red-1', targetsHash: targetsHash(['anna@x.ch']), state: 'active', lastSyncAt: '2026-11-28T03:00:00.000Z',
  }, patch);

type Call = [string, ...unknown[]];

/** Fake provider: keeps redirections in memory and records every call. */
function fakeClient(initial: ProviderRedirection[] = [], failOn?: { method: string; error: Error }) {
  const calls: Call[] = [];
  let redirections = initial.map((r) => ({ ...r, targets: [...r.targets] }));
  let next = 1;
  const maybeFail = (method: string) => { if (failOn?.method === method) throw failOn.error; };
  const client: InfomaniakClient = {
    async listRedirections(h) { calls.push(['listRedirections', h]); maybeFail('listRedirections'); return redirections.map((r) => ({ ...r })); },
    async createRedirection(h, localPart, targets) {
      calls.push(['createRedirection', h, localPart, targets]); maybeFail('createRedirection');
      const created = { id: `new-${next++}`, address: `${localPart}@${DOMAIN}`, targets: targets.map((email) => ({ email, confirmed: false })) };
      redirections.push(created);
      maybeFail('createReadBack');
      return created;
    },
    async setTargets(h, id, targets) { calls.push(['setTargets', h, id, targets]); maybeFail('setTargets'); },
    async deleteRedirection(h, id) { calls.push(['deleteRedirection', h, id]); maybeFail('deleteRedirection'); redirections = redirections.filter((r) => r.id !== id); },
    async resendConfirmation(h, id) { calls.push(['resendConfirmation', h, id]); },
  };
  return { client, calls };
}

const reader = (emails: Record<string, string | undefined> = { anna: 'anna@x.ch', bert: 'bert@x.ch' }): TargetReader => ({
  favouriteEmail: async (k) => emails[k],
  groupMembers: async () => [],
  groupAlias: async () => undefined,
});

function fakeStore(initial?: MailAliasModel) {
  const docs = new Map<string, MailAliasModel>(initial ? [[DOC_ID, initial]] : []);
  const writes: MailAliasModel[] = [];
  const store: AliasStore = {
    async read(id) { return docs.get(id); },
    async write(id, r) { writes.push(r); docs.set(id, r); },
  };
  return { store, writes };
}

function deps(client: InfomaniakClient, store: AliasStore, patch: Partial<SyncDeps> = {}): SyncDeps {
  return { client, reader: reader(), store, mailHostingId: HOSTING, emailDomain: DOMAIN, today: TODAY, now: NOW, ...patch };
}

const redirection = (id: string, address: string, targets: [string, boolean][]): ProviderRedirection =>
  ({ id, address, targets: targets.map(([email, confirmed]) => ({ email, confirmed })) });

describe('syncResponsibilityAlias', () => {
  it('a tracked row of another tenant: no provider call, error/provider tenant mismatch, row kept', async () => {
    const { client, calls } = fakeClient();
    const existing = row({ tenants: ['a'] });
    const { store, writes } = fakeStore(existing);
    const result = await syncResponsibilityAlias(deps(client, store), role({ tenants: ['b'] }));
    expect(calls).toEqual([]);
    expect(result).toMatchObject({ state: 'error', error: 'provider', errorDetail: 'tenant mismatch', providerId: 'red-1', tenants: ['a'] });
    expect(writes).toEqual([result]);
  });

  it('a tracked row with several tenants: no provider call either', async () => {
    const { client, calls } = fakeClient();
    const { store } = fakeStore(row({ tenants: ['t', 'a'] }));
    const result = await syncResponsibilityAlias(deps(client, store), role());
    expect(calls).toEqual([]);
    expect(result).toMatchObject({ state: 'error', errorDetail: 'tenant mismatch', providerId: 'red-1' });
  });

  it('first sync creates the redirection and writes providerId and targetsHash', async () => {
    const { client, calls } = fakeClient();
    const { store, writes } = fakeStore();
    const result = await syncResponsibilityAlias(deps(client, store), role());
    expect(calls).toEqual([['listRedirections', HOSTING], ['createRedirection', HOSTING, 'praesident', ['anna@x.ch']]]);
    expect(result).toMatchObject({
      okey: DOC_ID, tenants: ['t'], address: 'praesident@club.ch', localPart: 'praesident', domain: DOMAIN, sourceKey: 'responsibility.r1',
      kind: 'redirection', providerId: 'new-1', targetsHash: targetsHash(['anna@x.ch']), state: 'unconfirmed', unconfirmedCount: 1, lastSyncAt: NOW,
    });
    expect(result.error).toBeUndefined();
    expect(writes).toHaveLength(2);
    expect(writes[0]).toMatchObject({ state: 'pending', providerId: '', address: 'praesident@club.ch', targetsHash: targetsHash(['anna@x.ch']) });
    expect(writes[1]).toEqual(result);
  });

  describe('rule 1: not wanted', () => {
    it('hasManagedAlias off deletes the redirection and disables the row', async () => {
      const { client, calls } = fakeClient([redirection('red-1', 'praesident@club.ch', [['anna@x.ch', true]])]);
      const { store } = fakeStore(row());
      const result = await syncResponsibilityAlias(deps(client, store), role({ hasManagedAlias: false }));
      expect(calls).toEqual([['deleteRedirection', HOSTING, 'red-1']]);
      expect(result).toMatchObject({ state: 'disabled', providerId: '', targetsHash: '', unconfirmedCount: 0 });
      expect(result.error).toBeUndefined();
    });
    it('archived deletes the redirection and disables the row', async () => {
      const { client, calls } = fakeClient();
      const { store } = fakeStore(row());
      const result = await syncResponsibilityAlias(deps(client, store), role({ isArchived: true }));
      expect(calls).toEqual([['deleteRedirection', HOSTING, 'red-1']]);
      expect(result.state).toBe('disabled');
    });
    it('outside validFrom–validTo deletes the redirection and disables the row', async () => {
      const { client, calls } = fakeClient();
      const { store } = fakeStore(row());
      const result = await syncResponsibilityAlias(deps(client, store), role({ validFrom: '20200101', validTo: '20260101' }));
      expect(calls).toEqual([['deleteRedirection', HOSTING, 'red-1']]);
      expect(result.state).toBe('disabled');
    });
    it('a disabled row without providerId is returned unchanged, no call, no write', async () => {
      const { client, calls } = fakeClient();
      const existing = row({ providerId: '', targetsHash: '', state: 'disabled' });
      const { store, writes } = fakeStore(existing);
      const result = await syncResponsibilityAlias(deps(client, store), role({ hasManagedAlias: false }));
      expect(calls).toEqual([]);
      expect(writes).toEqual([]);
      expect(result).toBe(existing);
    });
    it('providerId set but no mail hosting: no call, error/no-mail-hosting keeping providerId', async () => {
      const { client, calls } = fakeClient();
      const { store, writes } = fakeStore(row());
      const result = await syncResponsibilityAlias(deps(client, store, { mailHostingId: '' }), role({ hasManagedAlias: false }));
      expect(calls).toEqual([]);
      expect(result).toMatchObject({ state: 'error', error: 'no-mail-hosting', providerId: 'red-1', targetsHash: targetsHash(['anna@x.ch']) });
      expect(writes).toEqual([result]);
    });
    it('an archived stand-in with no hosting and no providerId writes disabled, not an error', async () => {
      const { client, calls } = fakeClient();
      const { store } = fakeStore(row({ providerId: '', state: 'error', error: 'no-mail-hosting' }));
      const result = await syncResponsibilityAlias(deps(client, store, { mailHostingId: '', emailDomain: '' }), role({ hasManagedAlias: false, isArchived: true }));
      expect(calls).toEqual([]);
      expect(result.state).toBe('disabled');
    });
    it('never-synced responsibility without alias writes nothing', async () => {
      const { client, calls } = fakeClient();
      const { store, writes } = fakeStore();
      const result = await syncResponsibilityAlias(deps(client, store), role({ hasManagedAlias: false }));
      expect(calls).toEqual([]);
      expect(writes).toEqual([]);
      expect(result.state).toBe('disabled');
    });
    it('valid role without holder deletes the redirection: error/no-target', async () => {
      const { client, calls } = fakeClient();
      const { store } = fakeStore(row());
      const result = await syncResponsibilityAlias(deps(client, store), role({ responsibleAvatar: undefined }));
      expect(calls).toEqual([['deleteRedirection', HOSTING, 'red-1']]);
      expect(result).toMatchObject({ state: 'error', error: 'no-target', providerId: '' });
    });
  });

  it('rule 2: no mail hosting gives error/no-mail-hosting without a call', async () => {
    const { client, calls } = fakeClient();
    const { store } = fakeStore();
    const result = await syncResponsibilityAlias(deps(client, store, { mailHostingId: '' }), role());
    expect(calls).toEqual([]);
    expect(result).toMatchObject({ state: 'error', error: 'no-mail-hosting' });
    const r2 = await syncResponsibilityAlias(deps(client, store, { emailDomain: '' }), role());
    expect(r2).toMatchObject({ state: 'error', error: 'no-mail-hosting' });
    expect(calls).toEqual([]);
  });

  describe('rule 3: invalid address', () => {
    it.each([
      ['praesident@other.ch', /domain/i],
      ['-bad-@club.ch', /local part/i],
      ['Info@club.ch', /reserved/i],
      ['post.master@club.ch', /reserved/i],
      ['nobody', /domain/i],
    ])('%s gives error/provider without a call', async (email, detail) => {
      const { client, calls } = fakeClient();
      const { store } = fakeStore();
      const result = await syncResponsibilityAlias(deps(client, store), role({ email }));
      expect(calls).toEqual([]);
      expect(result).toMatchObject({ state: 'error', error: 'provider' });
      expect(result.errorDetail).toMatch(detail);
    });
    it('R7: deletes the tracked redirection when the address becomes reserved', async () => {
      const { client, calls } = fakeClient([redirection('red-1', 'praesident@club.ch', [['anna@x.ch', true]])]);
      const { store, writes } = fakeStore(row());
      const result = await syncResponsibilityAlias(deps(client, store), role({ email: 'admin@club.ch' }));
      expect(calls).toEqual([['deleteRedirection', HOSTING, 'red-1']]);
      expect(result).toMatchObject({ state: 'error', error: 'provider', providerId: '', targetsHash: '', address: 'admin@club.ch' });
      expect(result.errorDetail).toMatch(/reserved/);
      expect(writes).toEqual([result]);
    });
    it('R7: deletes the tracked redirection when the domain is wrong', async () => {
      const { client, calls } = fakeClient([redirection('red-1', 'praesident@club.ch', [['anna@x.ch', true]])]);
      const { store } = fakeStore(row());
      const result = await syncResponsibilityAlias(deps(client, store), role({ email: 'praesident@other.ch' }));
      expect(calls).toEqual([['deleteRedirection', HOSTING, 'red-1']]);
      expect(result).toMatchObject({ state: 'error', error: 'provider', providerId: '', targetsHash: '' });
      expect(result.errorDetail).toMatch(/domain/);
    });
    it('R7: a retryable delete failure keeps providerId and rethrows', async () => {
      const err = new InfomaniakError('down', 503, true, false);
      const { client } = fakeClient([], { method: 'deleteRedirection', error: err });
      const { store, writes } = fakeStore(row());
      await expect(syncResponsibilityAlias(deps(client, store), role({ email: 'admin@club.ch' }))).rejects.toBe(err);
      expect(writes).toHaveLength(1);
      expect(writes[0]).toMatchObject({ state: 'error', error: 'provider', providerId: 'red-1', address: 'praesident@club.ch' });
    });
  });

  it('rule 4: no favourite email deletes the redirection: error/no-target, never created empty', async () => {
    const { client, calls } = fakeClient();
    const { store } = fakeStore(row());
    const result = await syncResponsibilityAlias(deps(client, store, { reader: reader({}) }), role());
    expect(calls).toEqual([['deleteRedirection', HOSTING, 'red-1']]);
    expect(result).toMatchObject({ state: 'error', error: 'no-target', providerId: '' });
    const fresh = fakeClient();
    await syncResponsibilityAlias(deps(fresh.client, fakeStore().store, { reader: reader({}) }), role());
    expect(fresh.calls).toEqual([]);
  });

  it('rule 5: a changed address deletes the old redirection and creates the new one', async () => {
    const { client, calls } = fakeClient([redirection('red-1', 'praesident@club.ch', [['anna@x.ch', true]])]);
    const { store } = fakeStore(row());
    const result = await syncResponsibilityAlias(deps(client, store), role({ email: 'Vorsitz@Club.ch' }));
    expect(calls).toEqual([
      ['deleteRedirection', HOSTING, 'red-1'],
      ['listRedirections', HOSTING],
      ['createRedirection', HOSTING, 'vorsitz', ['anna@x.ch']],
    ]);
    expect(result).toMatchObject({ address: 'vorsitz@club.ch', localPart: 'vorsitz', providerId: 'new-1', state: 'unconfirmed' });
  });

  it('rule 6: same address and targets makes no call and returns the row', async () => {
    const { client, calls } = fakeClient();
    const existing = row();
    const { store, writes } = fakeStore(existing);
    const result = await syncResponsibilityAlias(deps(client, store), role());
    expect(calls).toEqual([]);
    expect(writes).toEqual([]);
    expect(result).toEqual(existing);
  });

  it('rule 6 does not apply to an error row', async () => {
    const { client, calls } = fakeClient([redirection('red-1', 'praesident@club.ch', [['anna@x.ch', true]])]);
    const { store } = fakeStore(row({ state: 'error', error: 'provider', errorDetail: 'boom' }));
    const result = await syncResponsibilityAlias(deps(client, store), role());
    expect(calls).toEqual([['listRedirections', HOSTING]]);
    expect(result).toMatchObject({ state: 'active', errorDetail: '' });
    expect(result.error).toBeUndefined();
  });

  it('rule 7: a holder change replaces the targets with one setTargets call', async () => {
    const { client, calls } = fakeClient([redirection('red-1', 'praesident@club.ch', [['anna@x.ch', true]])]);
    const { store } = fakeStore(row());
    const result = await syncResponsibilityAlias(deps(client, store), role({ responsibleAvatar: avatar('bert') }));
    expect(calls).toEqual([['listRedirections', HOSTING], ['setTargets', HOSTING, 'red-1', ['bert@x.ch']]]);
    expect(result).toMatchObject({ providerId: 'red-1', targetsHash: targetsHash(['bert@x.ch']), state: 'unconfirmed', unconfirmedCount: 1 });
  });

  it('rule 7: provider already matching (case-insensitive) needs no setTargets', async () => {
    const { client, calls } = fakeClient([redirection('red-1', 'praesident@club.ch', [['Anna@X.ch', true]])]);
    const { store } = fakeStore(row({ targetsHash: 'stale' }));
    const result = await syncResponsibilityAlias(deps(client, store), role());
    expect(calls).toEqual([['listRedirections', HOSTING]]);
    expect(result).toMatchObject({ state: 'active', unconfirmedCount: 0, targetsHash: targetsHash(['anna@x.ch']) });
  });

  it('rule 7: a redirection gone at the provider is created again', async () => {
    const { client, calls } = fakeClient();
    const { store } = fakeStore(row({ targetsHash: 'stale' }));
    const result = await syncResponsibilityAlias(deps(client, store), role());
    expect(calls).toEqual([['listRedirections', HOSTING], ['createRedirection', HOSTING, 'praesident', ['anna@x.ch']]]);
    expect(result.providerId).toBe('new-1');
  });

  it('R6: an unmanaged redirection with the same address is never touched: error/address-taken', async () => {
    const { client, calls } = fakeClient([redirection('foreign', 'Praesident@club.ch', [['someone@x.ch', true]])]);
    const { store, writes } = fakeStore();
    const result = await syncResponsibilityAlias(deps(client, store), role());
    expect(calls).toEqual([['listRedirections', HOSTING]]);
    expect(result).toMatchObject({ state: 'error', error: 'address-taken', providerId: '', targetsHash: '' });
    expect(result.errorDetail).toMatch(/delete/i);
    expect(writes).toEqual([result]);
  });

  it('R8: a create whose read-back fails leaves the row pending; the next run adopts it without a create', async () => {
    const err = new InfomaniakError('not found after creation', 0, true, false, true);
    const first = fakeClient([], { method: 'createReadBack', error: err });
    const { store, writes } = fakeStore();
    await expect(syncResponsibilityAlias(deps(first.client, store), role())).rejects.toBe(err);
    const last = writes[writes.length - 1];
    expect(last).toMatchObject({ state: 'pending', providerId: '', address: 'praesident@club.ch', targetsHash: targetsHash(['anna@x.ch']), errorDetail: 'InfomaniakError 0' });

    // same targets at the provider: adopted with no write call
    const second = fakeClient([redirection('lost', 'praesident@club.ch', [['anna@x.ch', false]])]);
    const adopted = await syncResponsibilityAlias(deps(second.client, store), role());
    expect(second.calls).toEqual([['listRedirections', HOSTING]]);
    expect(adopted).toMatchObject({ providerId: 'lost', state: 'unconfirmed', unconfirmedCount: 1 });
  });

  it('R8: an adopted lost create whose wanted targets changed since gets one setTargets', async () => {
    const { client, calls } = fakeClient([redirection('lost', 'praesident@club.ch', [['old@x.ch', false]])]);
    const { store } = fakeStore(row({ providerId: '', targetsHash: targetsHash(['old@x.ch']), state: 'pending' }));
    const result = await syncResponsibilityAlias(deps(client, store), role());
    expect(calls).toEqual([['listRedirections', HOSTING], ['setTargets', HOSTING, 'lost', ['anna@x.ch']]]);
    expect(result).toMatchObject({ providerId: 'lost', state: 'unconfirmed' });
  });

  it('R8b: a pending row whose hash does not match the same-address redirection: address-taken, no write calls', async () => {
    const { client, calls } = fakeClient([redirection('foreign', 'praesident@club.ch', [['someone@x.ch', true]])]);
    const { store } = fakeStore(row({ providerId: '', targetsHash: targetsHash(['anna@x.ch']), state: 'pending' }));
    const result = await syncResponsibilityAlias(deps(client, store), role());
    expect(calls).toEqual([['listRedirections', HOSTING]]);
    expect(result).toMatchObject({ state: 'error', error: 'address-taken', providerId: '' });
  });

  describe('R8b: a lost create is removed on every exit that does not adopt it', () => {
    const lost = () => fakeClient([redirection('lost', 'praesident@club.ch', [['anna@x.ch', false]])]);
    const pendingRow = () => row({ providerId: '', targetsHash: targetsHash(['anna@x.ch']), state: 'pending' });

    it('rule 1 (alias turned off)', async () => {
      const { client, calls } = lost();
      const { store } = fakeStore(pendingRow());
      const result = await syncResponsibilityAlias(deps(client, store), role({ hasManagedAlias: false }));
      expect(calls).toEqual([['listRedirections', HOSTING], ['deleteRedirection', HOSTING, 'lost']]);
      expect(result.state).toBe('disabled');
    });
    it('rule 3 (reserved address)', async () => {
      const { client, calls } = lost();
      const { store } = fakeStore(pendingRow());
      const result = await syncResponsibilityAlias(deps(client, store), role({ email: 'admin@club.ch' }));
      expect(calls).toEqual([['listRedirections', HOSTING], ['deleteRedirection', HOSTING, 'lost']]);
      expect(result).toMatchObject({ state: 'error', error: 'provider' });
    });
    it('rule 4 (no target)', async () => {
      const { client, calls } = lost();
      const { store } = fakeStore(pendingRow());
      const result = await syncResponsibilityAlias(deps(client, store, { reader: reader({}) }), role());
      expect(calls).toEqual([['listRedirections', HOSTING], ['deleteRedirection', HOSTING, 'lost']]);
      expect(result).toMatchObject({ state: 'error', error: 'no-target' });
    });
    it('rule 5 (address changed)', async () => {
      const { client, calls } = lost();
      const { store } = fakeStore(pendingRow());
      const result = await syncResponsibilityAlias(deps(client, store), role({ email: 'vorsitz@club.ch' }));
      expect(calls).toEqual([
        ['listRedirections', HOSTING], ['deleteRedirection', HOSTING, 'lost'],
        ['listRedirections', HOSTING], ['createRedirection', HOSTING, 'vorsitz', ['anna@x.ch']],
      ]);
      expect(result).toMatchObject({ address: 'vorsitz@club.ch', providerId: 'new-1' });
    });
    it('a same-address redirection with different targets is left untouched on an exit run', async () => {
      const { client, calls } = fakeClient([redirection('foreign', 'praesident@club.ch', [['someone@x.ch', true]])]);
      const { store } = fakeStore(pendingRow());
      const result = await syncResponsibilityAlias(deps(client, store), role({ hasManagedAlias: false }));
      expect(calls).toEqual([['listRedirections', HOSTING]]);
      expect(result.state).toBe('disabled');
    });
    it('a provider error during the cleanup keeps the row pending', async () => {
      const err = new InfomaniakError('slow down', 429, true, false);
      const { client } = fakeClient([], { method: 'listRedirections', error: err });
      const { store, writes } = fakeStore(pendingRow());
      await expect(syncResponsibilityAlias(deps(client, store), role({ hasManagedAlias: false }))).rejects.toBe(err);
      expect(writes).toHaveLength(1);
      expect(writes[0]).toMatchObject({ state: 'pending', providerId: '', targetsHash: targetsHash(['anna@x.ch']), errorDetail: 'InfomaniakError 429', lastSyncAt: NOW });
    });
  });

  it('R8: a non-pending row with an address match is address-taken, no write calls', async () => {
    const { client, calls } = fakeClient([redirection('lost', 'praesident@club.ch', [['anna@x.ch', true]])]);
    const { store } = fakeStore(row({ providerId: '', targetsHash: '', state: 'error', error: 'provider' }));
    const result = await syncResponsibilityAlias(deps(client, store), role());
    expect(calls).toEqual([['listRedirections', HOSTING]]);
    expect(result).toMatchObject({ state: 'error', error: 'address-taken', providerId: '' });
  });

  it('R6: a stale providerId with a foreign redirection on the address yields address-taken, no write call', async () => {
    const { client, calls } = fakeClient([redirection('foreign', 'praesident@club.ch', [['anna@x.ch', true]])]);
    const { store } = fakeStore(row({ targetsHash: 'stale' }));
    const result = await syncResponsibilityAlias(deps(client, store), role());
    expect(calls).toEqual([['listRedirections', HOSTING]]);
    expect(result).toMatchObject({ state: 'error', error: 'address-taken', providerId: '' });
  });

  it('rule 6: an unconfirmed row with unchanged targets refreshes the count from the provider, no write call', async () => {
    const { client, calls } = fakeClient([redirection('red-1', 'praesident@club.ch', [['anna@x.ch', true]])]);
    const { store, writes } = fakeStore(row({ state: 'unconfirmed', unconfirmedCount: 1 }));
    const result = await syncResponsibilityAlias(deps(client, store), role());
    expect(calls).toEqual([['listRedirections', HOSTING]]);
    expect(result).toMatchObject({ state: 'active', unconfirmedCount: 0, providerId: 'red-1', lastSyncAt: NOW });
    expect(writes).toEqual([result]);
  });

  it('rule 8: kept confirmed targets count as confirmed, new ones as unconfirmed', async () => {
    const { client, calls } = fakeClient([redirection('red-1', 'praesident@club.ch', [['anna@x.ch', true], ['old@x.ch', false]])]);
    const { store } = fakeStore(row({ targetsHash: 'stale' }));
    const result = await syncResponsibilityAlias(deps(client, store), role());
    expect(calls).toEqual([['listRedirections', HOSTING], ['setTargets', HOSTING, 'red-1', ['anna@x.ch']]]);
    expect(result).toMatchObject({ state: 'active', unconfirmedCount: 0 });
  });

  it('rule 9: conflict gives error/address-taken', async () => {
    const { client } = fakeClient([], { method: 'createRedirection', error: new InfomaniakError('exists', 409, false, true) });
    const { store, writes } = fakeStore();
    const result = await syncResponsibilityAlias(deps(client, store), role());
    expect(result).toMatchObject({ state: 'error', error: 'address-taken', providerId: '' });
    expect(writes).toEqual([expect.objectContaining({ state: 'pending' }), result]);
  });

  it('errorDetail never carries provider text such as a target address', async () => {
    const leak = 'target anna@x.ch is not allowed';
    for (const [method, err] of [
      ['createRedirection', new InfomaniakError(leak, 422, false, false)],
      ['createRedirection', new InfomaniakError(leak, 409, false, true)],
      ['createReadBack', new InfomaniakError(leak, 0, true, false, true)],
    ] as const) {
      const { client } = fakeClient([], { method, error: err });
      const { store, writes } = fakeStore();
      await syncResponsibilityAlias(deps(client, store), role()).catch(() => undefined);
      for (const w of writes) expect(w.errorDetail).not.toContain('anna@x.ch');
    }
    const { client } = fakeClient([redirection('red-1', 'praesident@club.ch', [['anna@x.ch', true]])], { method: 'setTargets', error: new InfomaniakError(leak, 400, false, false) });
    const { store, writes } = fakeStore(row());
    await syncResponsibilityAlias(deps(client, store), role({ responsibleAvatar: avatar('bert') }));
    expect(writes[writes.length - 1].errorDetail).not.toContain('anna@x.ch');
  });

  it('a create conflict re-reads the row: one that now has a providerId for the same address (a concurrent run won) is returned unchanged', async () => {
    const winner = row({ providerId: 'won-1', state: 'unconfirmed' });
    const { client } = fakeClient([], { method: 'createRedirection', error: new InfomaniakError('exists', 409, false, true) });
    let reads = 0;
    const writes: MailAliasModel[] = [];
    const store: AliasStore = {
      async read() { return reads++ === 0 ? undefined : winner; },
      async write(_id, r) { writes.push(r); },
    };
    const result = await syncResponsibilityAlias(deps(client, store), role());
    expect(result).toBe(winner);
    expect(writes).toEqual([expect.objectContaining({ state: 'pending' })]);
  });

  it('a target equal to the alias address itself is dropped; with nothing left it is the no-target path', async () => {
    const { client, calls } = fakeClient();
    const { store } = fakeStore();
    const self = reader({ anna: 'Praesident@club.ch', bert: 'bert@x.ch' });
    const result = await syncResponsibilityAlias(deps(client, store, { reader: self }), role({ delegateAvatar: avatar('bert'), delegateValidFrom: '20260101', delegateValidTo: '20271231' }));
    expect(calls).toEqual([['listRedirections', HOSTING], ['createRedirection', HOSTING, 'praesident', ['bert@x.ch']]]);
    expect(result.state).toBe('unconfirmed');
    const only = fakeClient();
    const second = await syncResponsibilityAlias(deps(only.client, fakeStore().store, { reader: self }), role());
    expect(only.calls).toEqual([]);
    expect(second).toMatchObject({ state: 'error', error: 'no-target' });
  });

  it('a non-retryable provider error gives error/provider without throwing', async () => {
    const { client } = fakeClient([redirection('red-1', 'praesident@club.ch', [['anna@x.ch', true]])], { method: 'setTargets', error: new InfomaniakError('bad', 400, false, false) });
    const { store } = fakeStore(row());
    const result = await syncResponsibilityAlias(deps(client, store), role({ responsibleAvatar: avatar('bert') }));
    expect(result).toMatchObject({ state: 'error', error: 'provider', errorDetail: 'InfomaniakError 400', providerId: 'red-1' });
  });

  it('a 429 writes error/provider and rethrows the InfomaniakError', async () => {
    const err = new InfomaniakError('slow down', 429, true, false);
    const { client } = fakeClient([], { method: 'listRedirections', error: err });
    const { store, writes } = fakeStore();
    await expect(syncResponsibilityAlias(deps(client, store), role())).rejects.toBe(err);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ state: 'error', error: 'provider', errorDetail: 'InfomaniakError 429', lastSyncAt: NOW });
  });

  it('a retryable error on the create POST after the old redirection was deleted: error/provider, providerId empty, rethrown', async () => {
    const err = new InfomaniakError('down', 503, true, false);
    const { client } = fakeClient([], { method: 'createRedirection', error: err });
    const { store, writes } = fakeStore(row());
    await expect(syncResponsibilityAlias(deps(client, store), role({ email: 'vorsitz@club.ch' }))).rejects.toBe(err);
    expect(writes.map((w) => w.state)).toEqual(['pending', 'error']);
    expect(writes[1]).toMatchObject({ error: 'provider', providerId: '', targetsHash: '', address: 'vorsitz@club.ch' });
  });

  it('a non-provider error thrown by the create leaves the pending pre-write and is rethrown', async () => {
    const err = new Error('socket hang up');
    const { client } = fakeClient([], { method: 'createRedirection', error: err });
    const { store, writes } = fakeStore();
    await expect(syncResponsibilityAlias(deps(client, store), role())).rejects.toBe(err);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ state: 'pending', providerId: '', targetsHash: targetsHash(['anna@x.ch']) });
  });
});

describe('firestoreAliasStore', () => {
  function fakeDb(data?: Record<string, unknown>) {
    const sets: { path: string; value: unknown }[] = [];
    const db = {
      collection: (c: string) => ({
        doc: (id: string) => ({
          get: async () => ({ id, exists: data !== undefined, data: () => data }),
          set: async (value: unknown) => { sets.push({ path: `${c}/${id}`, value }); },
        }),
      }),
    } as unknown as Firestore;
    return { db, sets };
  }

  it('read re-attaches the doc id as okey', async () => {
    const { db } = fakeDb({ address: 'a@club.ch', state: 'active' });
    expect(await firestoreAliasStore(db).read(DOC_ID)).toMatchObject({ okey: DOC_ID, address: 'a@club.ch', state: 'active' });
  });
  it('read of a missing doc gives undefined', async () => {
    const { db } = fakeDb();
    expect(await firestoreAliasStore(db).read(DOC_ID)).toBeUndefined();
  });
  it('write strips okey and undefined fields', async () => {
    const { db, sets } = fakeDb();
    await firestoreAliasStore(db).write(DOC_ID, row({ error: undefined }));
    expect(sets).toHaveLength(1);
    expect(sets[0].path).toBe(`mailAliases/${DOC_ID}`);
    const value = sets[0].value as Record<string, unknown>;
    expect('okey' in value).toBe(false);
    expect('error' in value).toBe(false);
    expect(value['providerId']).toBe('red-1');
  });
});
