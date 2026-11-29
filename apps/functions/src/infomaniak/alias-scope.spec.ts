import { describe, expect, it, vi } from 'vitest';
import { MailAliasModel, ResponsibilityModel } from '@okr/shared-models';
import { syncPlan } from './alias-scope';
import { type AliasStore, syncResponsibilityAlias } from './alias-sync';
import { type InfomaniakClient } from './infomaniak-client';

const role = (tenants: string[]): ResponsibilityModel =>
  Object.assign(new ResponsibilityModel(''), { okey: 'r1', tenants, email: 'praesident@b.ch', hasManagedAlias: true, responsibleAvatar: { key: 'anna', modelType: 'person' } });

describe('syncPlan', () => {
  it('syncs a single-tenant responsibility as is when there is no row or the row has the same tenant', () => {
    const r = role(['b']);
    expect(syncPlan(r, undefined)).toEqual([{ responsibility: r, mailTenant: 'b' }]);
    expect(syncPlan(r, { tenants: ['b'] })).toEqual([{ responsibility: r, mailTenant: 'b' }]);
  });

  it('an unmanaged responsibility without an alias row has nothing to sync (no step, no warning)', () => {
    const r = Object.assign(role(['a', 'b']), { hasManagedAlias: false });
    expect(syncPlan(r, undefined)).toEqual([]);
    expect(syncPlan(Object.assign(role(['b']), { hasManagedAlias: false }), undefined)).toEqual([]);
    // with a row it still has to be cleaned up
    expect(syncPlan(Object.assign(role(['b']), { hasManagedAlias: false }), { tenants: ['b'] })).toHaveLength(1);
  });

  it('removes the old alias under the row tenant first, then syncs under the own tenant', () => {
    const r = role(['b']);
    const steps = syncPlan(r, { tenants: ['a'] });
    expect(steps.map((x) => x.mailTenant)).toEqual(['a', 'b']);
    expect(steps[0].responsibility).toMatchObject({ okey: 'r1', tenants: ['a'], isArchived: true, hasManagedAlias: false });
    expect(steps[1].responsibility).toBe(r);
  });

  it('uses no mail hosting for a row without a single tenant and does not sync the responsibility', () => {
    const steps = syncPlan(role(['b']), { tenants: ['a', 'b'] });
    expect(steps).toHaveLength(1);
    expect(steps[0].mailTenant).toBeUndefined();
    expect(steps[0].responsibility.isArchived).toBe(true);
  });

  it('moving a responsibility to another tenant: the old id is deleted at the old hosting, never at the new one', async () => {
    const calls: [string, string, string][] = [];
    const client = {
      listRedirections: async (h: string) => { calls.push(['list', h, '']); return []; },
      createRedirection: vi.fn(async (_h: string, localPart: string) => ({ id: 'new-1', address: `${localPart}@b.ch`, targets: [] })),
      setTargets: vi.fn(), resendConfirmation: vi.fn(),
      deleteRedirection: async (h: string, id: string) => { calls.push(['delete', h, id]); },
    } as unknown as InfomaniakClient;
    let row: MailAliasModel | undefined = Object.assign(new MailAliasModel('a'), {
      okey: 'responsibility_r1', sourceKey: 'responsibility.r1', address: 'praesident@a.ch', localPart: 'praesident', domain: 'a.ch', providerId: 'old-9', state: 'active',
    });
    const store: AliasStore = { read: async () => row, write: async (_id, r) => { row = r; } };
    const hosting: Record<string, { mailHostingId: string; emailDomain: string }> = { a: { mailHostingId: 'A-host', emailDomain: 'a.ch' }, b: { mailHostingId: 'B-host', emailDomain: 'b.ch' } };
    const reader = { favouriteEmail: async () => 'anna@x.ch', groupMembers: async () => [], groupAlias: async () => undefined };

    for (const step of syncPlan(role(['b']), { tenants: ['a'] })) {
      await syncResponsibilityAlias({ client, reader, store, ...hosting[step.mailTenant as string], today: '20261129', now: 'now' }, step.responsibility);
    }
    expect(calls).toContainEqual(['delete', 'A-host', 'old-9']);
    expect(calls.filter((c) => c[0] === 'delete' && c[1] === 'B-host')).toEqual([]);
    expect(calls.findIndex((c) => c[0] === 'delete')).toBeLessThan(calls.findIndex((c) => c[0] === 'list' && c[1] === 'B-host'));
    expect(row).toMatchObject({ tenants: ['b'], providerId: 'new-1' });
  });
});
