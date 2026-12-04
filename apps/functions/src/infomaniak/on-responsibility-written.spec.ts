import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ sync: vi.fn(async (..._a: unknown[]): Promise<unknown> => undefined), docs: {} as Record<string, Record<string, unknown> | undefined>, read: [] as string[] }));
vi.mock('firebase-admin/firestore', () => ({
  getFirestore: () => ({ collection: (c: string) => ({ doc: (id: string) => ({ get: async () => { h.read.push(`${c}/${id}`); return { data: () => h.docs[`${c}/${id}`] }; } }) }) }),
}));
vi.mock('./alias-sync', () => ({ syncResponsibilityAlias: h.sync, firestoreAliasStore: () => ({}) }));
vi.mock('./alias-targets', () => ({ firestoreTargetReader: () => ({}) }));

import { ResponsibilityModel, type AvatarInfo } from '@okr/shared-models';
import { aliasRelevantChange, handleMailAlias } from './on-responsibility-written';
import type { ResponsibilityWrittenEvent } from '../responsibility/responsibility-written-event';

const avatar = (key: string): AvatarInfo => ({ key, name1: '', name2: '', modelType: 'person', type: '', subType: '', label: '' });
const role = (patch: Partial<ResponsibilityModel> = {}): ResponsibilityModel =>
  Object.assign(new ResponsibilityModel('t'), { okey: 'r1', email: 'praesident@club.ch', hasManagedAlias: true, responsibleAvatar: avatar('anna') }, patch);

describe('aliasRelevantChange', () => {
  it('is true when the delegate changes', () => {
    expect(aliasRelevantChange(role(), role({ delegateAvatar: avatar('ben') }))).toBe(true);
  });
  it.each([
    { email: 'chef@club.ch' }, { hasManagedAlias: false }, { responsibleAvatar: avatar('carl') }, { delegateValidFrom: '20261201' },
    { delegateValidTo: '20261231' }, { validFrom: '20260101' }, { validTo: '20271231' }, { isArchived: true }, { tenants: ['t', 'u'] },
  ])('is true for %j', (patch) => {
    expect(aliasRelevantChange(role(), role(patch))).toBe(true);
  });
  it('is false for a notes-only change', () => {
    expect(aliasRelevantChange(role(), role({ notes: 'new text' }))).toBe(false);
  });
  it('is true when a managed responsibility is deleted, false for an unmanaged one', () => {
    expect(aliasRelevantChange(role(), undefined)).toBe(true);
    expect(aliasRelevantChange(role({ hasManagedAlias: false }), undefined)).toBe(false);
  });
  it('follows hasManagedAlias on creation', () => {
    expect(aliasRelevantChange(undefined, role())).toBe(true);
    expect(aliasRelevantChange(undefined, role({ hasManagedAlias: false }))).toBe(false);
  });
});

describe('handleMailAlias', () => {
  beforeEach(() => {
    h.read = [];
    h.docs = { 'app-config/t': { mailHostingId: '4711', emailDomain: 'club.ch' }, 'app-config/a': { mailHostingId: 'A-host', emailDomain: 'a.ch' }, 'app-config/b': { mailHostingId: 'B-host', emailDomain: 'b.ch' } };
  });
  const run = (before: ResponsibilityModel | undefined, after: ResponsibilityModel | undefined) =>
    handleMailAlias({
      params: { id: 'r1' },
      data: { before: { data: () => before }, after: { data: () => after } },
    } as unknown as ResponsibilityWrittenEvent);

  it('syncs a deleted managed responsibility as an archived one', async () => {
    h.sync.mockClear();
    await run(role(), undefined);
    expect(h.sync).toHaveBeenCalledTimes(1);
    const deps = (h.sync.mock.calls[0] as unknown[])[0] as { mailHostingId: string };
    const r = (h.sync.mock.calls[0] as unknown[])[1] as ResponsibilityModel;
    expect(deps.mailHostingId).toBe('4711');
    expect(r).toMatchObject({ okey: 'r1', isArchived: true });
  });

  it('does not sync a notes-only change', async () => {
    h.sync.mockClear();
    await run(role(), role({ notes: 'x' }));
    expect(h.sync).not.toHaveBeenCalled();
  });

  it('switches off a multi-tenant responsibility with the mail tenant of its single-tenant alias row', async () => {
    h.sync.mockClear();
    h.docs['mailAliases/responsibility_r1'] = { tenants: ['a'] };
    const multi = role({ tenants: ['b', 'a'] });
    await run(role({ tenants: ['b', 'a'], hasManagedAlias: false }), multi);
    const deps = (h.sync.mock.calls[0] as unknown[])[0] as { mailHostingId: string };
    const r = (h.sync.mock.calls[0] as unknown[])[1] as ResponsibilityModel;
    expect(deps.mailHostingId).toBe('A-host');
    expect(r).toMatchObject({ tenants: ['a'], isArchived: true, hasManagedAlias: false });
    expect(h.read).not.toContain('app-config/b');
  });

  it('gives a multi-tenant responsibility without a usable alias row no mail hosting', async () => {
    h.sync.mockClear();
    await run(role({ hasManagedAlias: false }), role({ tenants: ['b', 'a'] }));
    const deps = (h.sync.mock.calls[0] as unknown[])[0] as { mailHostingId: string };
    expect(deps.mailHostingId).toBe('');
    expect((h.sync.mock.calls[0] as unknown[])[1]).toMatchObject({ isArchived: true, hasManagedAlias: false });
    expect(h.read.filter((x) => x.startsWith('app-config/'))).toEqual([]);
  });

  it('removes the old alias under the row tenant first when the responsibility moved to another tenant', async () => {
    h.sync.mockReset();
    h.sync.mockResolvedValue({ state: 'disabled', providerId: '' });
    h.docs['mailAliases/responsibility_r1'] = { tenants: ['a'] };
    await run(role({ tenants: ['b'], email: 'old@b.ch' }), role({ tenants: ['b'] }));
    const hosts = h.sync.mock.calls.map((c) => (c as unknown[])[0] as { mailHostingId: string }).map((d) => d.mailHostingId);
    const rs = h.sync.mock.calls.map((c) => (c as unknown[])[1] as ResponsibilityModel);
    expect(hosts).toEqual(['A-host', 'B-host']);
    expect(rs.map((r) => r.isArchived)).toEqual([true, false]);
  });

  it('does not run the real sync when the old alias could not be removed (no hosting under the row tenant)', async () => {
    h.sync.mockReset();
    h.sync.mockResolvedValue({ state: 'error', providerId: 'old-9' });
    h.docs['mailAliases/responsibility_r1'] = { tenants: ['a'] };
    h.docs['app-config/a'] = {};
    await run(role({ tenants: ['b'], email: 'old@b.ch' }), role({ tenants: ['b'] }));
    expect(h.sync).toHaveBeenCalledTimes(1);
    expect(((h.sync.mock.calls[0] as unknown[])[0] as { mailHostingId: string }).mailHostingId).toBe('');
  });
});
