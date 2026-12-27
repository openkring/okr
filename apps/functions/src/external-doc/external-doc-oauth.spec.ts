import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { connectionKeyOf, DRIVE_FILE_SCOPE, handleOAuthCallback, oauthRedirectUri, type OAuthDeps } from './external-doc-oauth';
import { signState, type OAuthState } from './signing';
import { openToken } from './token-crypto';
import { pendingGrantId, type PendingGrantDoc } from './pending-grant';

const logged: unknown[] = [];
vi.mock('firebase-functions/v2', () => {
  const log = (...args: unknown[]) => { logged.push(args); };
  return { logger: { info: log, warn: log, error: log } };
});

const NOW = Date.UTC(2026, 11, 12, 10, 0, 0);
const TOKEN_KEY = randomBytes(32).toString('base64');
const SIGNING_KEY = randomBytes(32).toString('base64');
const ORIGIN = 'https://app.seeclub.org';

const stateOf = (patch: Partial<OAuthState> = {}) =>
  signState({ uid: 'uid1', tenantId: 'scs', returnOrigin: ORIGIN, exp: NOW + 60_000, nonce: 'n', ...patch }, SIGNING_KEY);

function setup(opts: { scopes?: string[]; exchangeFails?: boolean; sharedGrant?: boolean; user?: { tenants: string[]; personKey: string } } = {}) {
  const saved: { id: string; grant: PendingGrantDoc }[] = [];
  const revoked: string[] = [];
  const exchangeCode = vi.fn(async () => {
    if (opts.exchangeFails) throw new Error('google code exchange failed: 400 invalid_grant');
    return { refreshToken: 'refresh-1', accessToken: 'access-1', email: 'Anna@Example.com', scopes: opts.scopes ?? ['openid', 'email', DRIVE_FILE_SCOPE] };
  });
  const deps: OAuthDeps = {
    now: () => NOW,
    secrets: () => ({ clientId: 'cid', clientSecret: 'csecret', tokenKey: TOKEN_KEY, signingKey: SIGNING_KEY }),
    redirectUri: () => 'https://europe-west6-demo.cloudfunctions.net/externalDocOauth',
    exchangeCode,
    revokeToken: async (t) => { revoked.push(t); },
    otherGrantInUse: async () => opts.sharedGrant ?? false,
    readUser: async (uid) => (uid === 'uid1' ? (opts.user ?? { tenants: ['scs'], personKey: 'person1' }) : undefined),
    newGrantCode: () => 'G'.repeat(43),
    savePendingGrant: async (id, grant) => { saved.push({ id, grant }); },
  };
  return { deps, saved, revoked, exchangeCode };
}

const failed = { status: 302, location: `${ORIGIN}/private/external-docs?connected=0` };

describe('oauthRedirectUri', () => {
  it('is the function’s own public URL', () => {
    expect(oauthRedirectUri('demo')).toBe('https://europe-west6-demo.cloudfunctions.net/externalDocOauth');
  });
});

describe('handleOAuthCallback', () => {
  it('parks the grant as pending (sealed under the future connection okey) and returns the grant code, activating nothing', async () => {
    const s = setup();
    const out = await handleOAuthCallback({ state: stateOf(), code: 'the-code' }, s.deps);
    const grantCode = 'G'.repeat(43);
    expect(out).toEqual({ status: 302, location: `${ORIGIN}/private/external-docs?connected=1#grant=${grantCode}` });
    expect(JSON.stringify(out)).not.toContain('the-code');
    expect(s.exchangeCode).toHaveBeenCalledWith('the-code', 'https://europe-west6-demo.cloudfunctions.net/externalDocOauth', 'cid', 'csecret');
    const [{ id, grant }] = s.saved;
    expect(id).toBe(pendingGrantId(grantCode));
    expect(id).not.toContain(grantCode);
    const connectionKey = connectionKeyOf('scs', 'uid1', 'anna@example.com');
    expect(grant).toMatchObject({ connectionKey, uid: 'uid1', tenantId: 'scs', email: 'Anna@Example.com', expiresAt: NOW + 10 * 60_000 });
    expect(JSON.stringify(grant)).not.toContain('refresh-1');
    expect(openToken(grant.sealed, TOKEN_KEY, connectionKey)).toBe('refresh-1');
    expect(() => openToken(grant.sealed, TOKEN_KEY, 'other-connection')).toThrow();
  });

  it('a forged or expired state gets a plain page, no redirect and no exchange', async () => {
    for (const state of ['', 'garbage.sig', stateOf({ exp: NOW - 1 }), signState({ uid: 'uid1', tenantId: 'scs', returnOrigin: 'https://evil.example', exp: NOW + 1, nonce: 'n' }, randomBytes(32).toString('base64'))]) {
      const s = setup();
      const out = await handleOAuthCallback({ state, code: 'the-code' }, s.deps);
      expect(out.status).toBe(400);
      expect(JSON.stringify(out)).not.toContain('the-code');
      expect(s.exchangeCode).not.toHaveBeenCalled();
    }
  });

  it('declined consent returns connected=0', async () => {
    const s = setup();
    expect(await handleOAuthCallback({ state: stateOf(), error: 'access_denied' }, s.deps)).toEqual(failed);
    expect(s.exchangeCode).not.toHaveBeenCalled();
  });

  it('a failing exchange returns connected=0 and logs no code or state', async () => {
    const s = setup({ exchangeFails: true });
    logged.length = 0;
    const state = stateOf();
    expect(await handleOAuthCallback({ state, code: 'the-code' }, s.deps)).toEqual(failed);
    expect(s.saved).toEqual([]);
    expect(JSON.stringify(logged)).not.toContain('the-code');
    expect(JSON.stringify(logged)).not.toContain(state);
  });

  it('a user who left the state’s tenant returns connected=0', async () => {
    const s = setup({ user: { tenants: ['other'], personKey: 'person1' } });
    expect(await handleOAuthCallback({ state: stateOf(), code: 'c' }, s.deps)).toEqual(failed);
    expect(s.exchangeCode).not.toHaveBeenCalled();
  });

  it('a grant without Drive access is not revoked when the account is in use elsewhere', async () => {
    const s = setup({ scopes: ['openid'], sharedGrant: true });
    expect(await handleOAuthCallback({ state: stateOf(), code: 'the-code' }, s.deps)).toEqual(failed);
    expect(s.revoked).toEqual([]);
  });

  it('a grant without Drive access is revoked and returns connected=0', async () => {
    const s = setup({ scopes: ['openid', 'email'] });
    expect(await handleOAuthCallback({ state: stateOf(), code: 'c' }, s.deps)).toEqual(failed);
    expect(s.revoked).toEqual(['refresh-1']);
    expect(s.saved).toEqual([]);
  });
});
