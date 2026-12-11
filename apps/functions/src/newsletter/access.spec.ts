import { describe, expect, it } from 'vitest';
import { fakeDb } from '../credit/testing/credit-fake-db';
import { adminKeysOf, canManage, loadNewsletter, loadViewer, NEWSLETTER_BLOCK, newsletterBlockEnabled } from './access';
import { buildGroupNewsletter } from './group-newsletter';

interface Fixture {
  config?: { features?: string[] };
  rollouts?: Record<string, unknown>[];
}

function dbWith(f: Fixture) {
  return {
    collection: (name: string) => {
      if (name === 'app-config') {
        return {
          doc: (id: string) => ({
            get: async () => ({
              exists: !!f.config && id === 't1',
              get: (field: string) => (field === 'enabledFeatures' ? f.config?.features : undefined),
            }),
          }),
        };
      }
      return { get: async () => ({ docs: (f.rollouts ?? []).map(r => ({ id: r['okey'] as string, data: () => r })) }) };
    },
  } as never;
}

/** `newsletter` is a beta block: a tenant gets it only through the rollout allow-list. */
const allow = { okey: 'newsletter', availability: 'beta', allowTenants: ['t1'], denyTenants: [] };

describe('newsletterBlockEnabled', () => {
  it('names the block', () => expect(NEWSLETTER_BLOCK).toBe('newsletter'));
  it('is true when enabled and the rollout offers it', async () => {
    expect(await newsletterBlockEnabled(dbWith({ config: { features: ['subject', 'newsletter'] }, rollouts: [allow] }), 't1')).toBe(true);
  });
  it('is false when the block is not enabled', async () => {
    expect(await newsletterBlockEnabled(dbWith({ config: { features: ['subject'] }, rollouts: [allow] }), 't1')).toBe(false);
  });
  it('is false when a rollout withdraws an enabled block', async () => {
    const withdrawn = { ...allow, availability: 'disabled' };
    expect(await newsletterBlockEnabled(dbWith({ config: { features: ['newsletter'] }, rollouts: [withdrawn] }), 't1')).toBe(false);
  });
  it('is false when the tenant is on the deny-list', async () => {
    const denied = { ...allow, denyTenants: ['t1'] };
    expect(await newsletterBlockEnabled(dbWith({ config: { features: ['newsletter'] }, rollouts: [denied] }), 't1')).toBe(false);
  });
  it('is false for a missing app-config doc', async () => {
    expect(await newsletterBlockEnabled(dbWith({ rollouts: [allow] }), 't1')).toBe(false);
  });
});

describe('loadViewer / loadNewsletter / canManage', () => {
  const db = () => fakeDb({
    'users/u1': { personKey: 'p1', tenants: ['t1'], roles: { contentAdmin: true } },
    'users/u2': { personKey: 'p2', tenants: ['t1'], roles: {} },
    'users/u3': { personKey: 'p3', tenants: ['t2'], roles: { admin: true } },
    'groups/nl': { kind: 'newsletter', tenants: ['t1'], parentModelType: 'org', parentKey: 't1', admins: [{ key: 'old' }] },
    'groups/g': { kind: 'group', tenants: ['t1'], admins: [{ key: 'chef' }], memberKeys: ['p2'] },
    'groups/g-newsletter': { kind: 'newsletter', newsletterScope: 'group', tenants: ['t1'], parentModelType: 'group', parentKey: 'g', adminKeys: [] },
    'groups/foreign': { kind: 'newsletter', tenants: ['t2'], parentModelType: 'org', parentKey: 't2' },
    'groups/foreign-parent': { kind: 'newsletter', tenants: ['t1'], parentModelType: 'group', parentKey: 'gx' },
    'groups/gx': { kind: 'group', tenants: ['t2'], adminKeys: ['p2'] },
  });

  it('reads the roles from the users doc and refuses another tenant', async () => {
    expect(await loadViewer(db(), 'u1', 't1')).toEqual({ personKey: 'p1', roles: { contentAdmin: true }, tenantId: 't1' });
    expect(await loadViewer(db(), 'u3', 't1')).toBeUndefined();
    expect(await loadViewer(db(), 'nobody', 't1')).toBeUndefined();
  });

  it('loads a newsletter of the tenant only, with its parent group', async () => {
    expect((await loadNewsletter(db(), 't1', 'g-newsletter'))?.parent?.okey).toBe('g');
    expect(await loadNewsletter(db(), 't1', 'foreign')).toBeUndefined();
    expect(await loadNewsletter(db(), 't1', 'g')).toBeUndefined();
    expect(await loadNewsletter(db(), 't1', 'missing')).toBeUndefined();
    // a parent of another tenant is not returned
    expect((await loadNewsletter(db(), 't1', 'foreign-parent'))?.parent).toBeUndefined();
  });

  it('merges admins[].key into adminKeys (legacy documents)', () => {
    expect(adminKeysOf({ admins: [{ key: 'a' }, {}, null], adminKeys: ['b', ''] }).sort()).toEqual(['a', 'b']);
  });

  it('decides management: role, legacy admin, parent-group admin; never across tenants', async () => {
    const v = (personKey: string, roles = {}, tenantId = 't1') => ({ personKey, roles, tenantId });
    expect(await canManage(db(), v('x', { contentAdmin: true }), 'nl')).toBe(true);
    expect(await canManage(db(), v('old'), 'nl')).toBe(true);
    expect(await canManage(db(), v('chef'), 'g-newsletter')).toBe(true);
    expect(await canManage(db(), v('chef'), 'nl')).toBe(false);
    expect(await canManage(db(), v('p2'), 'g-newsletter')).toBe(false);
    expect(await canManage(db(), v('p2'), 'foreign-parent')).toBe(false);
    expect(await canManage(db(), v('x', { admin: true }), 'foreign')).toBe(false);
    expect(await canManage(db(), v('', {}), 'nl')).toBe(false);
  });

  it('a group admin removed from the group no longer manages its newsletter (no stale copy)', async () => {
    const store: Record<string, Record<string, unknown>> = {
      'groups/g': { kind: 'group', name: 'Chor', tenants: ['t1'], admins: [{ key: 'chef' }], adminKeys: ['chef'] },
    };
    store['groups/g-newsletter'] = buildGroupNewsletter('g', store['groups/g']);
    const v = { personKey: 'chef', roles: {}, tenantId: 't1' };
    expect(await canManage(fakeDb(store), v, 'g-newsletter')).toBe(true);
    store['groups/g'] = { ...store['groups/g'], admins: [], adminKeys: [] };
    expect(await canManage(fakeDb(store), v, 'g-newsletter')).toBe(false);
  });
});
