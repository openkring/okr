import {
  deliveredOfTenant, deviceBadgeSum, groupUidsByToken, isOkrPusherAppId, MATRIX_PUSH_APP_ID, portalIconBadge,
  pusherAppIdFor, pushTapTarget, withTenantParam,
} from './portal-badge.util';

const valid = (id: string) => /^[a-z0-9]{2,20}$/.test(id);

describe('pusherAppIdFor', () => {
  it('keeps the shared id in tenant apps', () => expect(pusherAppIdFor('scs', false)).toBe(MATRIX_PUSH_APP_ID));
  it('appends the tenant in the portal', () => expect(pusherAppIdFor('bkg', true)).toBe(`${MATRIX_PUSH_APP_ID}.bkg`));
  it('falls back without tenant', () => expect(pusherAppIdFor('', true)).toBe(MATRIX_PUSH_APP_ID));
  it('falls back when too long for Synapse', () => expect(pusherAppIdFor('x'.repeat(60), true)).toBe(MATRIX_PUSH_APP_ID));
});

describe('isOkrPusherAppId', () => {
  it('accepts the shared id and portal ids', () => {
    expect(isOkrPusherAppId(MATRIX_PUSH_APP_ID)).toBe(true);
    expect(isOkrPusherAppId(`${MATRIX_PUSH_APP_ID}.scs`)).toBe(true);
    expect(isOkrPusherAppId(undefined)).toBe(true);
  });
  it('refuses other apps and bare prefixes', () => {
    expect(isOkrPusherAppId('im.vector.app.ios')).toBe(false);
    expect(isOkrPusherAppId(`${MATRIX_PUSH_APP_ID}.`)).toBe(false);
    expect(isOkrPusherAppId(`${MATRIX_PUSH_APP_ID}x`)).toBe(false);
  });
});

describe('groupUidsByToken', () => {
  it('groups distinct uids per token and skips empty rows', () => {
    const g = groupUidsByToken([
      { token: 't1', uid: 'a' }, { token: 't1', uid: 'b' }, { token: 't1', uid: 'a' },
      { token: 't2', uid: 'c' }, { token: '', uid: 'x' }, { token: 't3', uid: '' },
    ]);
    expect(g.get('t1')).toEqual(['a', 'b']);
    expect(g.get('t2')).toEqual(['c']);
    expect(g.size).toBe(2);
  });
});

describe('deviceBadgeSum', () => {
  it('sums the known ledgers', () => {
    expect(deviceBadgeSum(['a', 'b', 'c'], new Map([['a', 2], ['b', undefined], ['c', 5]]))).toBe(7);
  });
  it('is unknown when no ledger is known', () => {
    expect(deviceBadgeSum(['a', 'b'], new Map([['a', undefined]]))).toBeUndefined();
    expect(deviceBadgeSum([], new Map())).toBeUndefined();
  });
  it('counts a uid once and 0 as known', () => {
    expect(deviceBadgeSum(['a', 'a'], new Map([['a', 3]]))).toBe(3);
    expect(deviceBadgeSum(['a'], new Map([['a', 0]]))).toBe(0);
  });
  it('clamps at 9999', () => {
    expect(deviceBadgeSum(['a', 'b'], new Map([['a', 9000], ['b', 9000]]))).toBe(9999);
  });
});

describe('pushTapTarget', () => {
  it('navigates in the shown tenant', () => {
    expect(pushTapTarget({ url: '/task/my', tenantId: 'scs' }, 'scs', true, valid)).toEqual({ kind: 'navigate', url: '/task/my' });
  });
  it('switches to another tenant in the portal', () => {
    expect(pushTapTarget({ url: '/private/chat?selectedRoom=!r', tenantId: 'bkg' }, 'scs', true, valid))
      .toEqual({ kind: 'switch', url: '/private/chat?selectedRoom=%21r&tenant=bkg' });
  });
  it('switches to the start page without a url', () => {
    expect(pushTapTarget({ tenantId: 'bkg' }, 'scs', true, valid)).toEqual({ kind: 'switch', url: '/?tenant=bkg' });
  });
  it('never switches in a tenant app or for an invalid tenant', () => {
    expect(pushTapTarget({ url: '/a', tenantId: 'bkg' }, 'scs', false, valid)).toEqual({ kind: 'navigate', url: '/a' });
    expect(pushTapTarget({ url: '/a', tenantId: 'B/G' }, 'scs', true, valid)).toEqual({ kind: 'navigate', url: '/a' });
  });
  it('ignores absolute and protocol-relative urls', () => {
    expect(pushTapTarget({ url: 'https://evil.example/x' }, 'scs', true, valid)).toEqual({ kind: 'none' });
    expect(pushTapTarget({ url: '//evil.example/x' }, 'scs', true, valid)).toEqual({ kind: 'none' });
    expect(pushTapTarget(undefined, 'scs', true, valid)).toEqual({ kind: 'none' });
  });
});

describe('withTenantParam', () => {
  it('replaces an existing tenant parameter and keeps the hash', () => {
    expect(withTenantParam('/x?tenant=a&b=1#h', 'scs')).toBe('/x?b=1&tenant=scs#h');
  });
});

describe('deliveredOfTenant', () => {
  it('keeps only the tenant\'s notifications', () => {
    const list = [{ id: 1, data: { tenantId: 'scs' } }, { id: 2, data: { tenantId: 'bkg' } }, { id: 3 }, { id: 4, data: null }];
    expect(deliveredOfTenant(list, 'scs').map((n) => n.id)).toEqual([1]);
  });
});

describe('portalIconBadge', () => {
  it('adds the other tenants to the own total', () => {
    expect(portalIconBadge(2, { bkg: 3, p13: null, scs: 99 }, 'scs')).toBe(5);
  });
  it('is unknown while the own total is', () => {
    expect(portalIconBadge(undefined, { bkg: 3 }, 'scs')).toBeUndefined();
  });
});
