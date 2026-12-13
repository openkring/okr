import { describe, expect, it } from 'vitest';

import { accountDeletionModeOf, escapeMailText, loginDeletionPlan, pusherAppIdsToRemove, renderCancellationRequest } from './delete-my-login';

describe('accountDeletionModeOf', () => {
  it('reads a known mode', () => {
    expect(accountDeletionModeOf({ accountDeletion: 'request' })).toBe('request');
    expect(accountDeletionModeOf({ accountDeletion: 'delete' })).toBe('delete');
  });
  it('falls back to none for a legacy or unknown value', () => {
    expect(accountDeletionModeOf(undefined)).toBe('none');
    expect(accountDeletionModeOf({})).toBe('none');
    expect(accountDeletionModeOf({ accountDeletion: 'all' })).toBe('none');
  });
});

describe('loginDeletionPlan', () => {
  it('deletes a login of this tenant only', () => {
    expect(loginDeletionPlan(['scs'], 'scs')).toBe('delete');
  });
  it('detaches when the login serves other tenants too', () => {
    expect(loginDeletionPlan(['scs', 'bkg'], 'scs')).toBe('detach');
  });
  it('refuses a foreign tenant or a missing doc', () => {
    expect(loginDeletionPlan(['bkg'], 'scs')).toBe('refuse');
    expect(loginDeletionPlan(undefined, 'scs')).toBe('refuse');
    expect(loginDeletionPlan(['scs'], '')).toBe('refuse');
  });
});

describe('pusherAppIdsToRemove', () => {
  it('removes any pusher of a token only this account holds', () => {
    expect(pusherAppIdsToRemove('scs', false)).toEqual([undefined]);
  });
  it('removes only the tenant pusher of a portal token shared with other accounts', () => {
    const ids = pusherAppIdsToRemove('scs', true);
    expect(ids).toHaveLength(1);
    expect(ids[0]).toMatch(/\.scs$/);
  });
});

describe('renderCancellationRequest', () => {
  it('names the person and escapes html', () => {
    const { subject, html } = renderCancellationRequest('Seeclub', 'Anna <b>Muster</b>', 'a@b.ch', '13.12.2026');
    expect(subject).toContain('Anna <b>Muster</b>');
    expect(html).toContain('Anna &lt;b&gt;Muster&lt;/b&gt; (a@b.ch)');
    expect(html).not.toContain('<b>');
  });
  it('escapes quotes', () => {
    expect(escapeMailText(`"x'`)).toBe('&quot;x&#39;');
  });
});
