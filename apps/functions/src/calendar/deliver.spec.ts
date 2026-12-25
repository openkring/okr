import { describe, expect, it } from 'vitest';
import { accountChannels, bannerLogoUrl, eventUrl, pickChannels, recipientChannels, securityChannels } from './deliver';

const pick = (newsDelivery: unknown) => pickChannels({ newsDelivery }, 'event');

describe('pickChannels', () => {
  it('reads the two electronic channels', () => {
    expect(pick(['email', 'chat'])).toEqual({ push: true, email: true });
    expect(pick(['email'])).toEqual({ push: false, email: true });
    expect(pick(['chat'])).toEqual({ push: true, email: false });
  });
  it('ignores post', () => expect(pick(['post'])).toEqual({ push: false, email: false }));
  it('treats a missing value as the default (both)', () => expect(pick(undefined)).toEqual({ push: true, email: true }));
  it('maps the legacy number 4 (InAppNotification) to push', () => expect(pick(4)).toEqual({ push: true, email: false }));
});

describe('accountChannels', () => {
  it('uses the account of the tenant, not a foreign one', () => {
    const accounts = [
      { uid: 'k', tenants: ['kwa'], newsDelivery: ['email'] },
      { uid: 's', tenants: ['scs'], newsDelivery: ['chat'] },
    ];
    expect(accountChannels(accounts, 'scs', 'event')).toEqual({ push: true, email: false });
  });
  it('is undefined without an account in the tenant', () => {
    expect(accountChannels([{ uid: 'k', tenants: ['kwa'], newsDelivery: ['email'] }], 'scs', 'event')).toBeUndefined();
  });
  it('skips an archived account', () => {
    expect(accountChannels([{ uid: 's', tenants: ['scs'], isArchived: true }], 'scs', 'event')).toBeUndefined();
  });
});

describe('recipientChannels', () => {
  const foreign = [{ uid: 'k', tenants: ['kwa'], newsDelivery: ['chat'] }];
  it('follows the account of the tenant when there is one', () => {
    expect(recipientChannels([{ uid: 's', tenants: ['scs'], newsDelivery: ['chat'] }], 'scs', 'invitation', true)).toEqual({ push: true, email: false });
  });
  it('skips a person without an account by default', () => {
    expect(recipientChannels(foreign, 'scs', 'event')).toBeUndefined();
    expect(recipientChannels([], 'scs', 'event')).toBeUndefined();
  });
  it('emails a person without an account when allowed', () => {
    expect(recipientChannels(foreign, 'scs', 'invitation', true)).toEqual({ push: false, email: true });
    expect(recipientChannels([], 'scs', 'invitation', true)).toEqual({ push: false, email: true });
  });
});

describe('recipientChannels per source (1.241)', () => {
  it('uses the source for push and email', () => {
    const accounts = [{ uid: 'u', tenants: ['t'], notifications: { invitation: [], event: ['email'] } }];
    expect(recipientChannels(accounts, 't', 'invitation')).toEqual({ push: false, email: false });
    expect(recipientChannels(accounts, 't', 'event')).toEqual({ push: false, email: true });
  });
  it('judges each account of the tenant by its own settings', () => {
    const accounts = [
      { uid: 'a', tenants: ['t'], notifications: { event: [] } },
      { uid: 'b', tenants: ['t'], notifications: { event: ['chat'] } },
    ];
    expect(recipientChannels(accounts, 't', 'event')).toEqual({ push: true, email: false });
  });
  it('no account, invitation: email as today', () => expect(recipientChannels([], 't', 'invitation', true)).toEqual({ push: false, email: true }));
  it('security ignores the settings', () => {
    const accounts = [{ uid: 'u', tenants: ['t'], newsDelivery: ['post'] }];
    expect(recipientChannels(accounts, 't', 'security')).toEqual({ push: true, email: true });
  });
});

describe('securityChannels (spec 1.196 R22, 1.241)', () => {
  it('security gives push and email', () => {
    expect(securityChannels({ push: false, email: false })).toEqual({ push: true, email: true });
    expect(securityChannels({ push: true, email: false })).toEqual({ push: true, email: true });
  });
  it('still tells nobody without an account in the tenant', () => {
    expect(securityChannels(undefined)).toBeUndefined();
  });
});

describe('eventUrl', () => {
  it('is absolute on the app domain', () => {
    expect(eventUrl({ appName: 'x', appUrl: 'https://app.seeclub.org', brandColor: '', logoUrl: '' }, 'abc')).toBe('https://app.seeclub.org/calevent/my/c-calevents?event=abc');
  });
});

describe('bannerLogoUrl', () => {
  it('points at the generated maskable raster beside the master', () => {
    expect(bannerLogoUrl('tenant/scs/logo/scs-logo.svg')).toBe('https://bkaiser.imgix.net/tenant/scs/logo/logo-maskable.png?w=96&h=96&fm=png&auto=');
    expect(bannerLogoUrl('/tenant/elab/logo/logo.png?x=1')).toBe('https://bkaiser.imgix.net/tenant/elab/logo/logo-maskable.png?w=96&h=96&fm=png&auto=');
  });
  it('is empty without a directory', () => {
    expect(bannerLogoUrl('logo.svg')).toBe('');
    expect(bannerLogoUrl('')).toBe('');
    expect(bannerLogoUrl(undefined)).toBe('');
  });
});
