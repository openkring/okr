import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  send: vi.fn(async (..._a: unknown[]) => undefined),
  limit: vi.fn(async (..._a: unknown[]) => ({ allowed: true, remaining: 2, retryAfterMs: 0 })),
  logs: [] as string[],
  blockOn: ['la21'] as string[],
}));

vi.mock('firebase-functions/v2', () => ({
  logger: {
    warn: (m: string) => h.logs.push(m), error: (m: string) => h.logs.push(m), info: (m: string) => h.logs.push(m),
  },
}));
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentCreated: (_o: unknown, fn: unknown) => fn }));
vi.mock('firebase-functions/params', () => ({
  defineSecret: () => ({ value: () => 'secret' }),
  projectID: { value: () => 'proj' },
}));
vi.mock('firebase-admin/firestore', () => ({ getFirestore: vi.fn() }));
vi.mock('../calendar/answer-link', async () => {
  const actual = await vi.importActual<typeof import('../calendar/answer-link')>('../calendar/answer-link');
  return { ...actual, invitationLinkSecret: { value: () => 'secret' } };
});
vi.mock('../auth/email-transport', () => ({ sendEmailViaProvider: h.send }));
vi.mock('../auth/email-templates', () => ({ getAppEmailConfig: async () => ({ from: 'Verein <no-reply@x.ch>' }) }));
vi.mock('../email/render-email', () => ({
  renderEmail: async (req: { body: string }) => ({ html: `<div class="layout">${req.body}</div>`, text: '', subject: '' }),
}));
vi.mock('../publicApi/rateLimit', () => ({ checkRateLimit: h.limit }));
vi.mock('../contacts-dav/dav-auth', () => ({
  tenantFeatures: vi.fn(async (_db: unknown, tenantId: string) => new Set(h.blockOn.includes(tenantId) ? ['newsletter'] : [])),
}));

import { fakeDb, Store } from '../credit/testing/credit-fake-db';
import {
  checkNewsletterGroup, createNewsletterSignup, mailboxKey, newsletterOptionsFor, publicGroupNewsletterOptions, sendSignupConfirmation,
  submitNewsletterSignup,
} from './signup';
import type { NewsletterSignupDoc } from './types';

const T = 'la21';
const ctx = { secret: 'secret', projectId: 'proj' };
const NOW = new Date('2026-11-21T10:00:00Z');

const signup = (over: Partial<NewsletterSignupDoc> = {}): NewsletterSignupDoc => ({
  tenants: [T], groupKey: 'nl1', formKey: 'f1', firstName: 'Anna', lastName: 'Muster', email: 'anna@example.ch',
  city: 'Stäfa', createdAt: '20261121110000', expiresAt: '20261128110000', state: 'pending', ...over,
});

let store: Store;
beforeEach(() => {
  h.send.mockClear();
  h.limit.mockClear();
  h.limit.mockImplementation(async () => ({ allowed: true, remaining: 2, retryAfterMs: 0 }));
  h.logs.length = 0;
  h.blockOn = [T];
  store = {
    'groups/nl1': {
      name: 'Dorfnews', subTitle: 'Neues aus dem Dorf', kind: 'newsletter', isArchived: false, tenants: [T],
      newsletterScope: 'public', parentModelType: 'org', parentKey: T,
    },
    'groups/plain': { name: 'Gruppe', kind: 'group', isArchived: false, tenants: [T] },
    'groups/old': { name: 'Alt', kind: 'newsletter', isArchived: true, tenants: [T] },
    'groups/other': { name: 'Fremd', kind: 'newsletter', isArchived: false, tenants: ['other'] },
  };
});

describe('createNewsletterSignup', () => {
  it('stores a pending doc with the normalised email, the group and a 7-day expiry', async () => {
    const db = fakeDb(store);
    const key = await createNewsletterSignup(db, {
      tenantId: T, formKey: 'f1', now: NOW,
      values: { groupKey: 'nl1', firstName: ' Anna ', lastName: 'Muster', email: ' Anna@Example.CH ', city: 'Stäfa', extra: 'x' },
    });
    const doc = Object.entries(store).find(([p]) => p === `newsletterSignups/${key}`)?.[1];
    expect(doc).toEqual({
      tenants: [T], groupKey: 'nl1', formKey: 'f1', firstName: 'Anna', lastName: 'Muster', email: 'anna@example.ch',
      city: 'Stäfa', createdAt: '20261121110000', expiresAt: '20261128110000', state: 'pending',
    });
  });
});

describe('createNewsletterSignup prospectKey', () => {
  it('carries the prospectKey on the pending doc', async () => {
    const key = await createNewsletterSignup(fakeDb(store), {
      tenantId: T, formKey: 'f1', now: NOW, prospectKey: 'pr1', values: { groupKey: 'nl1', email: 'a@b.ch' },
    });
    expect(store[`newsletterSignups/${key}`]).toMatchObject({ prospectKey: 'pr1' });
  });
  it('an invitation signup for the same mailbox is still limited to one mail per 24 h', async () => {
    const first = signup({ prospectKey: 'pr1' });
    store['newsletterSignups/s1'] = { ...first, mailboxKey: 'anna@example.ch', mailedAt: '20261121100000' };
    store['newsletterSignups/s2'] = { ...signup({ prospectKey: 'pr1' }) };
    await sendSignupConfirmation(fakeDb(store), 's2', signup({ prospectKey: 'pr1' }), { ...ctx, now: NOW });
    expect(h.send).not.toHaveBeenCalled();
  });
});

describe('createNewsletterSignup email shape', () => {
  it.each(['', 'nope', 'a@b', 'a b@c.ch'])('refuses %j', async (email) => {
    await expect(createNewsletterSignup(fakeDb(store), { tenantId: T, formKey: 'f1', now: NOW, values: { groupKey: 'nl1', email } }))
      .rejects.toMatchObject({ code: 'invalid-argument' });
  });
});

describe('submitNewsletterSignup', () => {
  const implicit = { id: 'g', key: 'groupKey', type: 'implicit', order: 1 };
  const base = (fields: unknown, values: Record<string, unknown>, isSpam = false) => ({
    db: fakeDb(store),
    input: { isSpam, fields: fields as never, tenantId: T, formKey: 'f1', values, now: NOW },
  });
  const signups = () => Object.keys(store).filter((p) => p.startsWith('newsletterSignups/'));
  const ok = { groupKey: 'nl1', email: 'a@b.ch' };

  it('stores the signup with formKey and groupKey for a section-only implicit field', async () => {
    const { db, input } = base([implicit], ok);
    const key = await submitNewsletterSignup(db, input);
    expect(store[`newsletterSignups/${key}`]).toMatchObject({ formKey: 'f1', groupKey: 'nl1', state: 'pending' });
  });
  it('spam stores nothing and returns a random id', async () => {
    const { db, input } = base([implicit], ok, true);
    expect(await submitNewsletterSignup(db, input)).toMatch(/^[0-9a-f-]{36}$/);
    expect(signups()).toHaveLength(0);
  });
  it.each([
    ['no groupKey field', [{ id: 'x', key: 'email', type: 'email' }]],
    ['groupKey is an ordinary field', [{ id: 'g', key: 'groupKey', type: 'text' }]],
    ['implicit with a default value', [{ ...implicit, defaultValue: 'nl1' }]],
  ])('refuses %s as form-closed', async (_n, fields) => {
    const { db, input } = base(fields, ok);
    await expect(submitNewsletterSignup(db, input)).rejects.toMatchObject({ code: 'failed-precondition', message: 'form-closed' });
    expect(signups()).toHaveLength(0);
  });
  it('refuses an empty resolved groupKey', async () => {
    const { db, input } = base([implicit], { groupKey: '', email: 'a@b.ch' });
    await expect(submitNewsletterSignup(db, input)).rejects.toMatchObject({ code: 'failed-precondition' });
    expect(signups()).toHaveLength(0);
  });
});

describe('mailboxKey', () => {
  it('folds gmail variants to one mailbox', () => {
    expect(mailboxKey('a.b+x@GMail.com')).toBe(mailboxKey('ab@googlemail.com'));
    expect(mailboxKey('ab@googlemail.com')).toBe('ab@gmail.com');
  });
  it('strips a +tag and keeps dots on other domains', () => {
    expect(mailboxKey('a+x@example.ch')).toBe('a@example.ch');
    expect(mailboxKey('a.b@example.ch')).toBe('a.b@example.ch');
  });
});

describe('sendSignupConfirmation dedupe', () => {
  const at = { ...ctx, now: NOW };
  const run = async (key: string) => sendSignupConfirmation(fakeDb(store), key, store[`newsletterSignups/${key}`] as never, at);

  it('marks the signup mailed, and skips a variant of the same mailbox mailed < 24 h ago', async () => {
    store['newsletterSignups/s1'] = signup({ email: 'a.b@gmail.com' });
    store['newsletterSignups/s2'] = signup({ email: 'ab+x@googlemail.com' });
    await run('s1');
    expect(store['newsletterSignups/s1']).toMatchObject({ mailboxKey: 'ab@gmail.com', mailedAt: '20261121110000' });
    await run('s2');
    expect(h.send).toHaveBeenCalledTimes(1);
  });
  it('sends when the earlier mail was >= 24 h ago', async () => {
    store['newsletterSignups/s1'] = signup({ mailboxKey: 'anna@example.ch', mailedAt: '20261120100000' });
    store['newsletterSignups/s2'] = signup();
    await run('s2');
    expect(h.send).toHaveBeenCalledTimes(1);
  });
  it('sends for a different group of the same mailbox', async () => {
    store['newsletterSignups/s1'] = signup({ mailboxKey: 'anna@example.ch', mailedAt: '20261121100000', groupKey: 'other' });
    store['newsletterSignups/s2'] = signup();
    await run('s2');
    expect(h.send).toHaveBeenCalledTimes(1);
  });
  it('sends when the earlier signup has expired', async () => {
    store['newsletterSignups/s1'] = signup({ mailboxKey: 'anna@example.ch', mailedAt: '20261121100000', expiresAt: '20261121105959' });
    store['newsletterSignups/s2'] = signup();
    await run('s2');
    expect(h.send).toHaveBeenCalledTimes(1);
  });
  it('a failing marker write is logged as such and the mail still counts as sent', async () => {
    store['newsletterSignups/s1'] = signup();
    const db = fakeDb(store);
    const failing = { collection: (n: string) => ({ ...(db.collection(n) as object), doc: (id: string) => ({ ...(db.collection(n).doc(id) as object), update: async () => { throw new Error('x'); } }), where: (db.collection(n) as never as { where: unknown }).where }) } as never;
    await sendSignupConfirmation(failing, 's1', store['newsletterSignups/s1'] as never, at);
    expect(h.send).toHaveBeenCalledTimes(1);
    const logs = h.logs.join('\n');
    expect(logs).toContain('marker write failed');
    expect(logs).not.toContain('failed to send');
  });
});

describe('checkNewsletterGroup', () => {
  it('accepts a live newsletter of the tenant and returns its name and subTitle', async () => {
    expect(await checkNewsletterGroup(fakeDb(store), T, 'nl1')).toEqual({ ok: true, name: 'Dorfnews', subTitle: 'Neues aus dem Dorf' });
  });
  it.each(['plain', 'old', 'other', 'missing', ''])('rejects %s', async (key) => {
    expect(await checkNewsletterGroup(fakeDb(store), T, key)).toEqual({ ok: false });
  });
});

describe('sendSignupConfirmation', () => {
  it('sends one mail whose html carries the signed confirm link', async () => {
    await sendSignupConfirmation(fakeDb(store), 'sig1', signup(), ctx);
    expect(h.send).toHaveBeenCalledTimes(1);
    const [provider, opts] = h.send.mock.calls[0] as [string, { to: string[]; subject: string; html: string }];
    expect(provider).toBe('mailtrap_api');
    expect(opts.to).toEqual(['anna@example.ch']);
    expect(opts.subject).toBe('Bitte bestätige deine Anmeldung zum Newsletter Dorfnews');
    expect(opts.html).toContain('https://europe-west6-proj.cloudfunctions.net/newsletterConfirm?s=sig1&amp;h=');
    expect(opts.html).toContain('Anmeldung bestätigen');
    expect(opts.html).toContain('Neues aus dem Dorf');
  });

  it.each(['plain', 'old', 'other'])('sends nothing for group %s and logs no address', async (groupKey) => {
    await sendSignupConfirmation(fakeDb(store), 'sig1', signup({ groupKey }), ctx);
    expect(h.send).not.toHaveBeenCalled();
    expect(h.logs.join('\n')).not.toContain('anna@example.ch');
  });

  it('sends nothing when the link secret is empty', async () => {
    await sendSignupConfirmation(fakeDb(store), 'sig1', signup(), { ...ctx, secret: '' });
    expect(h.send).not.toHaveBeenCalled();
  });

  it('keys the limit on a hash, never the clear address', async () => {
    await sendSignupConfirmation(fakeDb(store), 'sig1', signup(), ctx);
    const key = h.limit.mock.calls[0][1] as string;
    expect(key).toMatch(/^[0-9a-f]{64}$/);
  });

  it('sends no mail once the daily address limit is reached (the fourth signup)', async () => {
    let n = 0;
    h.limit.mockImplementation(async () => (++n <= 3 ? { allowed: true, remaining: 0, retryAfterMs: 0 } : { allowed: false, remaining: 0, retryAfterMs: 1 }));
    for (let i = 0; i < 4; i++) await sendSignupConfirmation(fakeDb(store), `sig${i}`, signup(), ctx);
    expect(h.send).toHaveBeenCalledTimes(3);
    expect(h.logs.join('\n')).not.toContain('anna@example.ch');
  });

  it('does not throw when the provider fails', async () => {
    h.send.mockRejectedValueOnce(new Error('boom anna@example.ch'));
    await expect(sendSignupConfirmation(fakeDb(store), 'sig1', signup(), ctx)).resolves.toBeUndefined();
    expect(h.logs.join('\n')).not.toContain('anna@example.ch');
  });
});

/*-------------------- 1.213 §5.7 — public group newsletters on the website signup --------------------*/

describe('website signup with several newsletters (1.213 §5.7)', () => {
  const gnl = (over: Record<string, unknown> = {}) => ({
    kind: 'newsletter', isArchived: false, tenants: [T], newsletterScope: 'public', parentModelType: 'group', ...over,
  });
  beforeEach(() => {
    store['groups/chor-newsletter'] = gnl({ name: 'Chor-News', parentKey: 'chor', parentName: 'Chor' });
    store['groups/velo-newsletter'] = gnl({ name: 'Velo-Post', parentKey: 'velo', parentName: 'Velogruppe' });
    store['groups/intern-newsletter'] = gnl({ name: 'Intern', parentKey: 'intern', parentName: 'Vorstand', newsletterScope: 'group' });
    store['groups/tenant-newsletter'] = gnl({ name: 'Nur Mitglieder', parentKey: 'tn', parentName: 'TN', newsletterScope: 'tenant' });
    store['groups/legacy-newsletter'] = gnl({ name: 'Ohne Scope', parentKey: 'lg', parentName: 'LG', newsletterScope: undefined });
    store['groups/alt-newsletter'] = gnl({ name: 'Alt', parentKey: 'alt', parentName: 'Alt', isArchived: true });
    store['groups/fremd-newsletter'] = gnl({ name: 'Fremd', parentKey: 'fremd', parentName: 'Fremd', tenants: ['other'] });
    store['groups/orgnl2'] = gnl({ name: 'Zweiter Org-Newsletter', parentModelType: 'org', parentKey: T });
    store['groups/chor'] = { name: 'Chor', kind: 'group', isArchived: false, tenants: [T], newsletterScope: 'public' };
  });

  describe('publicGroupNewsletterOptions', () => {
    it('lists only public, live, group-owned newsletters of the tenant, by name, with the owner group', async () => {
      expect(await publicGroupNewsletterOptions(fakeDb(store), T)).toEqual([
        { key: 'chor-newsletter', name: 'Chor-News', ownerName: 'Chor' },
        { key: 'velo-newsletter', name: 'Velo-Post', ownerName: 'Velogruppe' },
      ]);
    });
    it('lists nothing of another tenant', async () => {
      expect(await publicGroupNewsletterOptions(fakeDb(store), 'nobody')).toEqual([]);
    });
  });

  describe('newsletterOptionsFor (the form definition)', () => {
    it('offers the group newsletters next to a public org-owned fixed newsletter', async () => {
      expect((await newsletterOptionsFor(fakeDb(store), T, 'nl1')).map((o) => o.key)).toEqual(['chor-newsletter', 'velo-newsletter']);
    });
    it('offers nothing when the fixed newsletter is group-owned', async () => {
      expect(await newsletterOptionsFor(fakeDb(store), T, 'chor-newsletter')).toEqual([]);
    });
    it('offers nothing when the fixed newsletter is not public', async () => {
      store['groups/nl1'] = { ...store['groups/nl1'], newsletterScope: 'tenant' };
      expect(await newsletterOptionsFor(fakeDb(store), T, 'nl1')).toEqual([]);
    });
    it('offers nothing when the block is off', async () => {
      h.blockOn = [];
      expect(await newsletterOptionsFor(fakeDb(store), T, 'nl1')).toEqual([]);
    });
    it.each(['', 'missing', 'other', 'old'])('offers nothing for fixed newsletter %j', async (key) => {
      expect(await newsletterOptionsFor(fakeDb(store), T, key)).toEqual([]);
    });
  });

  describe('submitNewsletterSignup with values.groupKeys', () => {
    const implicit = { id: 'g', key: 'groupKey', type: 'implicit', order: 1 };
    const submit = (values: Record<string, unknown>, isSpam = false) =>
      submitNewsletterSignup(fakeDb(store), { isSpam, fields: [implicit] as never, tenantId: T, formKey: 'f1', values, now: NOW });
    const signups = () => Object.keys(store).filter((p) => p.startsWith('newsletterSignups/'));

    it('keeps only offered keys: a group-scope, a tenant-scope, a foreign, an archived, an org-owned and an unknown key are dropped', async () => {
      const key = await submit({
        groupKey: 'nl1', email: 'a@b.ch',
        groupKeys: ['chor-newsletter', 'intern-newsletter', 'tenant-newsletter', 'fremd-newsletter', 'alt-newsletter', 'orgnl2', 'nope', 'chor-newsletter', 'nl1', 42, { x: 1 }],
      });
      expect(store[`newsletterSignups/${key}`]).toMatchObject({ groupKey: 'nl1', extraGroupKeys: ['chor-newsletter'] });
    });
    it('stores no extraGroupKeys without a choice (old forms.js sends none)', async () => {
      const key = await submit({ groupKey: 'nl1', email: 'a@b.ch' });
      expect(store[`newsletterSignups/${key}`]).not.toHaveProperty('extraGroupKeys');
    });
    it.each([['a string', 'chor-newsletter'], ['an object', { 0: 'chor-newsletter' }], ['null', null]])('ignores groupKeys given as %s', async (_n, groupKeys) => {
      const key = await submit({ groupKey: 'nl1', email: 'a@b.ch', groupKeys });
      expect(store[`newsletterSignups/${key}`]).not.toHaveProperty('extraGroupKeys');
    });
    it('takes no extra keys when the fixed newsletter is group-owned', async () => {
      store['groups/nl1'] = { ...store['groups/nl1'], parentModelType: 'group', parentKey: 'chor' };
      const key = await submit({ groupKey: 'nl1', email: 'a@b.ch', groupKeys: ['velo-newsletter'] });
      expect(store[`newsletterSignups/${key}`]).not.toHaveProperty('extraGroupKeys');
    });
    it('ignores more than 50 requested keys beyond the first 50', async () => {
      const many = [...Array.from({ length: 60 }, (_, i) => `x${i}`), 'velo-newsletter'];
      const key = await submit({ groupKey: 'nl1', email: 'a@b.ch', groupKeys: many });
      expect(store[`newsletterSignups/${key}`]).not.toHaveProperty('extraGroupKeys');
    });
    it.each([['tenant'], ['group']])('refuses a fixed newsletter of scope %s as form-closed', async (scope) => {
      store['groups/nl1'] = { ...store['groups/nl1'], newsletterScope: scope };
      await expect(submit({ groupKey: 'nl1', email: 'a@b.ch' })).rejects.toMatchObject({ code: 'failed-precondition', message: 'form-closed' });
      expect(signups()).toHaveLength(0);
    });
    it('refuses a legacy fixed newsletter without scope (reads as tenant)', async () => {
      store['groups/nl1'] = { ...store['groups/nl1'] };
      delete store['groups/nl1']['newsletterScope'];
      await expect(submit({ groupKey: 'nl1', email: 'a@b.ch' })).rejects.toMatchObject({ code: 'failed-precondition', message: 'form-closed' });
    });
    it.each(['old', 'other', 'plain', 'missing'])('refuses fixed newsletter %s as form-closed', async (groupKey) => {
      await expect(submit({ groupKey, email: 'a@b.ch' })).rejects.toMatchObject({ code: 'failed-precondition', message: 'form-closed' });
      expect(signups()).toHaveLength(0);
    });
    it('refuses when the newsletter block is off, spam alike', async () => {
      h.blockOn = [];
      await expect(submit({ groupKey: 'nl1', email: 'a@b.ch' })).rejects.toMatchObject({ code: 'failed-precondition', message: 'form-closed' });
      await expect(submit({ groupKey: 'nl1', email: 'a@b.ch' }, true)).rejects.toMatchObject({ code: 'failed-precondition', message: 'form-closed' });
      expect(signups()).toHaveLength(0);
    });
  });
});
