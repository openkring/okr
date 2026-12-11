import { describe, expect, it } from 'vitest';
import type { GroupModel } from '@okr/shared-models';
import {
  canManageNewsletter,
  groupNewsletterKey,
  isNewsletterVisibleTo,
  newsletterInvariantErrors,
  newsletterScopeOf,
  type NewsletterViewer,
} from './newsletter-scope.util';

const nl = (o: Partial<GroupModel> = {}) =>
  ({ kind: 'newsletter', tenants: ['t1'], isArchived: false, adminKeys: [], parentModelType: 'org', parentKey: 'o1', ...o }) as unknown as GroupModel;
const viewer = (o: Partial<NewsletterViewer> = {}): NewsletterViewer => ({ personKey: 'p1', roles: { registered: true }, tenantId: 't1', ...o });

describe('newsletter scope util', () => {
  it('reads scope with tenant default', () => {
    expect(newsletterScopeOf({} as GroupModel)).toBe('tenant');
    expect(newsletterScopeOf({ newsletterScope: 'public' })).toBe('public');
  });
  it('builds the group newsletter key', () => {
    expect(groupNewsletterKey('g1')).toBe('g1-newsletter');
  });
  it('tenant and public are visible within the tenant only', () => {
    for (const s of ['tenant', 'public'] as const) {
      expect(isNewsletterVisibleTo(nl({ newsletterScope: s }), viewer())).toBe(true);
      expect(isNewsletterVisibleTo(nl({ newsletterScope: s }), viewer({ tenantId: 't2' }))).toBe(false);
    }
  });
  it('group scope needs parent membership', () => {
    const g = nl({ newsletterScope: 'group' });
    expect(isNewsletterVisibleTo(g, viewer(), { memberKeys: ['p1'] })).toBe(true);
    expect(isNewsletterVisibleTo(g, viewer(), { memberKeys: ['p2'] })).toBe(false);
    expect(isNewsletterVisibleTo(g, viewer())).toBe(false);
  });
  it('archived is never visible', () => {
    expect(isNewsletterVisibleTo(nl({ isArchived: true }), viewer())).toBe(false);
  });
  it('manage by role, parent admin or own admin', () => {
    for (const r of ['contentAdmin', 'memberAdmin', 'privileged', 'admin'] as const) {
      expect(canManageNewsletter(nl(), viewer({ roles: { [r]: true } }))).toBe(true);
    }
    expect(canManageNewsletter(nl(), viewer())).toBe(false);
    expect(canManageNewsletter(nl(), viewer(), { admins: [], adminKeys: ['p1'] })).toBe(true);
    expect(canManageNewsletter(nl({ adminKeys: ['p1'] }), viewer())).toBe(true);
  });
  it('reports invariant errors', () => {
    expect(newsletterInvariantErrors({ kind: 'newsletter', newsletterScope: 'group', parentModelType: 'org', parentKey: 'o1' })).toEqual(['scopeGroupNeedsGroupParent']);
    expect(newsletterInvariantErrors({ kind: 'newsletter', newsletterScope: 'tenant', parentModelType: 'org', parentKey: '' })).toContain('missingParent');
    expect(newsletterInvariantErrors({ kind: 'newsletter', newsletterScope: 'group', parentModelType: 'group', parentKey: 'g1' })).toEqual([]);
  });
});
