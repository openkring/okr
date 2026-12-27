import { describe, expect, it, vi } from 'vitest';

vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { pendingGrantId, type PendingGrantDoc } from '../../external-doc/pending-grant';
import { signState } from '../../external-doc/signing';
import { openToken } from '../../external-doc/token-crypto';
import { CALENDAR_SCOPE } from './gcal-client';
import { calsyncRedirectUri, handleCalsyncCallback, type CalsyncOAuthDeps } from './oauth';

const TOKEN_KEY = Buffer.alloc(32, 7).toString('base64');
const SIGNING_KEY = Buffer.alloc(32, 9).toString('base64');
const NOW = 1_800_000_000_000;
const CODE = 'C'.repeat(43);
const ORIGIN = 'https://app.example.org';
const PAGE = `${ORIGIN}/calevent/my/c-calevents`;

const state = (patch: object = {}, key = SIGNING_KEY) =>
  signState({ uid: 'u1', tenantId: 't1', returnOrigin: ORIGIN, exp: NOW + 60_000, nonce: 'n', ...patch }, key);

function setup(opts: { scopes?: string[]; shared?: boolean; user?: { tenants: string[]; personKey: string } } = {}) {
  const pending = new Map<string, PendingGrantDoc>();
  const revoked: string[] = [];
  const deps: CalsyncOAuthDeps = {
    now: () => NOW,
    secrets: () => ({ clientId: 'cid', clientSecret: 'cs', tokenKey: TOKEN_KEY, signingKey: SIGNING_KEY }),
    redirectUri: () => 'https://fn/calendarSyncOauth',
    exchangeCode: vi.fn(async () => ({ refreshToken: 'refresh', accessToken: 'access', email: 'anna@example.com', scopes: opts.scopes ?? [CALENDAR_SCOPE, 'openid'] })),
    revokeToken: async (t) => { revoked.push(t); },
    otherGrantInUse: vi.fn(async () => opts.shared ?? false),
    readUser: async () => opts.user ?? { tenants: ['t1'], personKey: 'p1' },
    newGrantCode: () => CODE,
    savePendingGrant: async (id, grant) => { pending.set(id, grant); },
  };
  return { deps, pending, revoked };
}

describe('calendarSyncOauth', () => {
  it('has its own redirect URI', () => {
    expect(calsyncRedirectUri('demo')).toBe('https://europe-west6-demo.cloudfunctions.net/calendarSyncOauth');
  });

  it.each([['garbage'], [state({ exp: NOW - 1 })], [state({}, TOKEN_KEY)]])('answers 400 to a bad or expired state %#', async (s) => {
    const { deps, pending } = setup();
    expect((await handleCalsyncCallback({ state: s, code: 'c' }, deps)).status).toBe(400);
    expect(pending.size).toBe(0);
    expect(deps.exchangeCode).not.toHaveBeenCalled();
  });

  it('parks the sealed grant under its own pending id and returns the code in the fragment', async () => {
    const { deps, pending, revoked } = setup();
    expect(await handleCalsyncCallback({ state: state(), code: 'c' }, deps)).toEqual({ status: 302, location: `${PAGE}?calsync=1#grant=${CODE}` });
    expect([...pending.keys()]).toEqual([pendingGrantId(`calsync:${CODE}`)]);
    const grant = pending.get(pendingGrantId(`calsync:${CODE}`)) as PendingGrantDoc;
    expect(grant).toMatchObject({ connectionKey: 'u1_t1', uid: 'u1', tenantId: 't1', email: 'anna@example.com', expiresAt: NOW + 10 * 60_000 });
    expect(openToken(grant.sealed, TOKEN_KEY, 'calsync_u1_t1')).toBe('refresh');
    expect(revoked).toEqual([]);
  });

  it('refuses a grant without the calendar permission and gives it back', async () => {
    const { deps, pending, revoked } = setup({ scopes: ['openid', 'email'] });
    expect(await handleCalsyncCallback({ state: state(), code: 'c' }, deps)).toEqual({ status: 302, location: `${PAGE}?calsync=0` });
    expect(pending.size).toBe(0);
    expect(revoked).toEqual(['refresh']);
    // nothing is excluded: the member's own earlier sync of the same account counts too
    expect(deps.otherGrantInUse).toHaveBeenCalledWith('anna@example.com', '');
  });

  it('does not revoke a grant another connection uses', async () => {
    const { deps, revoked } = setup({ scopes: ['openid'], shared: true });
    await handleCalsyncCallback({ state: state(), code: 'c' }, deps);
    expect(revoked).toEqual([]);
  });

  it('returns ?calsync=0 when consent was refused, the user does not match or Google fails', async () => {
    const failed = { status: 302, location: `${PAGE}?calsync=0` };
    expect(await handleCalsyncCallback({ state: state(), error: 'access_denied' }, setup().deps)).toEqual(failed);
    expect(await handleCalsyncCallback({ state: state(), code: 'c' }, setup({ user: { tenants: ['t2'], personKey: 'p1' } }).deps)).toEqual(failed);
    const { deps } = setup();
    deps.exchangeCode = async () => { throw new Error('google code exchange failed: 400'); };
    expect(await handleCalsyncCallback({ state: state(), code: 'c' }, deps)).toEqual(failed);
  });
});
