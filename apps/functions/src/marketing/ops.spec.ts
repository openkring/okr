import { describe, expect, it, vi } from 'vitest';
import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { ProspectModel } from '@okr/shared-models';

import { fakeDb, type Store } from '../credit/testing/credit-fake-db';
import { makeMarketingOps, MARKETING_MONTHLY_CAP, MARKETING_PROVIDER_ID, monthlyQuotaId, type MarketingDeps } from './ops';

vi.mock('firebase-admin/firestore', () => ({ getFirestore: vi.fn(), FieldValue: { serverTimestamp: () => 'ts' } }));
// inviteToNewsletter reaches the signup module, which defines secrets and a Firestore trigger on import
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentCreated: (_o: unknown, fn: unknown) => fn }));
vi.mock('firebase-functions/params', () => ({ defineSecret: () => ({ value: () => 'secret' }), projectID: { value: () => 'proj' } }));
vi.mock('../calendar/answer-link', () => ({ invitationLinkSecret: { value: () => 'secret' } }));
vi.mock('../auth/email-transport', () => ({ sendEmailViaProvider: vi.fn() }));
vi.mock('../auth/email-templates', () => ({ getAppEmailConfig: async () => ({ from: 'x' }) }));
vi.mock('../email/render-email', () => ({ renderEmail: async () => ({ html: '' }) }));
vi.mock('../publicApi/rateLimit', () => ({ checkRateLimit: vi.fn() }));

const ADMIN = { tenants: ['kring'], roles: { admin: true }, personKey: 'pers1', firstName: 'Bruno', lastName: 'K' };

function prospect(patch: Partial<ProspectModel> = {}): ProspectModel {
  return Object.assign(new ProspectModel('kring'), { okey: 'p1', name: 'Ruderclub Muster', contactName: 'Anna', ...patch });
}

function setup(opts: { store?: Store; user?: Record<string, unknown>; prospect?: ProspectModel; count?: number | Record<string, number>; gemini?: string; blocked?: boolean; website?: () => Promise<unknown>; facts?: () => Promise<unknown> } = {}) {
  const deps = {
    readUser: vi.fn(async () => opts.user ?? ADMIN),
    readProspect: vi.fn(async () => opts.prospect ?? prospect()),
    checkWindow: vi.fn(async () => undefined),
    getMonthlyCount: vi.fn(async (id: string) => (typeof opts.count === 'object' ? (opts.count[id] ?? 0) : (opts.count ?? 0))),
    incrementMonthlyCount: vi.fn(async () => undefined),
    readTimeline: vi.fn(async () => []),
    isBlocked: vi.fn(async () => opts.blocked ?? false),
    generate: vi.fn(async (_who: unknown, _prompt: string): Promise<string | undefined> => opts.gemini ?? 'Zusammenfassung'),
    readWebsite: vi.fn(opts.website ?? (async () => [{ url: 'https://verein.ch/', text: 'Ruderclub' }])),
    readSiteFacts: vi.fn(opts.facts ?? (async () => ({ name: 'Ruderclub Muster', city: 'Stäfa', email: 'info@muster.ch', phone: '', description: '' }))),
    writeActivity: vi.fn(async () => undefined),
    now: () => Date.UTC(2026, 11, 4, 10),
    db: () => fakeDb(opts.store ?? {}),
  };
  const ops = makeMarketingOps(deps as unknown as MarketingDeps);
  return { deps, ops };
}

function req(data: Record<string, unknown>, uid: string | null = 'u1'): CallableRequest<unknown> {
  return { data, auth: uid ? { uid, token: {} } : undefined } as unknown as CallableRequest<unknown>;
}

describe('marketingAgent ops — guards', () => {
  it('refuses an unauthenticated call', async () => {
    const { ops, deps } = setup();
    await expect(ops['summarize'](req({ prospectKey: 'p1' }, null))).rejects.toMatchObject({ code: 'unauthenticated' });
    expect(deps.generate).not.toHaveBeenCalled();
  });

  it('refuses a non-admin', async () => {
    const { ops, deps } = setup({ user: { ...ADMIN, roles: { privileged: true } } });
    await expect(ops['summarize'](req({ prospectKey: 'p1' }))).rejects.toMatchObject({ code: 'permission-denied' });
    expect(deps.generate).not.toHaveBeenCalled();
  });

  it('refuses a prospect of another tenant', async () => {
    const { ops } = setup({ prospect: prospect({ tenants: ['scs'] }) });
    await expect(ops['summarize'](req({ prospectKey: 'p1' }))).rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('withdrawn prospect → failed-precondition, Gemini not called, nothing counted', async () => {
    const { ops, deps } = setup({ prospect: prospect({ status: 'withdrawn' }) });
    await expect(ops['summarize'](req({ prospectKey: 'p1' }))).rejects.toMatchObject({ code: 'failed-precondition' });
    expect(deps.generate).not.toHaveBeenCalled();
    expect(deps.checkWindow).not.toHaveBeenCalled();
    expect(deps.incrementMonthlyCount).not.toHaveBeenCalled();
  });

  it('archived prospect → failed-precondition', async () => {
    const { ops, deps } = setup({ prospect: prospect({ isArchived: true }) });
    await expect(ops['draftFollowUp'](req({ prospectKey: 'p1', kind: 'reminder' }))).rejects.toMatchObject({ code: 'failed-precondition' });
    expect(deps.generate).not.toHaveBeenCalled();
  });

  it(`monthly count ${MARKETING_MONTHLY_CAP} → resource-exhausted and Gemini not called`, async () => {
    const { ops, deps } = setup({ count: MARKETING_MONTHLY_CAP });
    await expect(ops['summarize'](req({ prospectKey: 'p1' }))).rejects.toMatchObject({ code: 'resource-exhausted' });
    expect(deps.getMonthlyCount).toHaveBeenCalledWith('marketing-agent:kring', expect.any(Number));
    expect(deps.generate).not.toHaveBeenCalled();
    expect(deps.incrementMonthlyCount).not.toHaveBeenCalled();
  });

  it('counts per tenant: tenant A at the cap does not block tenant B', async () => {
    const count = { [monthlyQuotaId('scs')]: MARKETING_MONTHLY_CAP, [monthlyQuotaId('kring')]: 3 };
    const b = setup({ count, user: { ...ADMIN, tenants: ['kring'] } });
    await expect(b.ops['summarize'](req({ prospectKey: 'p1' }))).resolves.toMatchObject({ quotaLeft: MARKETING_MONTHLY_CAP - 4 });
    expect(b.deps.incrementMonthlyCount).toHaveBeenCalledWith('marketing-agent:kring', expect.any(Number));
    const a = setup({ count, user: { ...ADMIN, tenants: ['scs'] }, prospect: prospect({ tenants: ['scs'] }) });
    await expect(a.ops['summarize'](req({ prospectKey: 'p1' }))).rejects.toMatchObject({ code: 'resource-exhausted' });
  });

  it('quotaLeft never goes below 0', async () => {
    const { ops } = setup({ count: MARKETING_MONTHLY_CAP - 1 });
    await expect(ops['summarize'](req({ prospectKey: 'p1' }))).resolves.toMatchObject({ quotaLeft: 0 });
  });

  it('checks the window quota per caller before the monthly count', async () => {
    const { ops, deps } = setup();
    deps.checkWindow.mockRejectedValueOnce(new HttpsError('resource-exhausted', 'slow down'));
    await expect(ops['summarize'](req({ prospectKey: 'p1' }))).rejects.toMatchObject({ code: 'resource-exhausted' });
    expect(deps.getMonthlyCount).not.toHaveBeenCalled();
    expect(deps.checkWindow).toHaveBeenCalledWith(
      MARKETING_PROVIDER_ID, { tenantId: 'kring', uid: 'u1', isAdmin: true }, { limit: 5, windowMs: 10 * 60_000 },
    );
  });

  it('refuses an unknown follow-up kind before any quota is touched', async () => {
    const { ops, deps } = setup();
    await expect(ops['draftFollowUp'](req({ prospectKey: 'p1', kind: 'spam' }))).rejects.toMatchObject({ code: 'invalid-argument' });
    expect(deps.checkWindow).not.toHaveBeenCalled();
  });
});

describe('marketingAgent ops — work', () => {
  it('summarize: success counts once and writes one audit doc without prompt text', async () => {
    const { ops, deps } = setup({ gemini: '  Kurz: alles gut.  ' });
    const res = await ops['summarize'](req({ prospectKey: 'p1' }));
    expect(res).toEqual({ summary: 'Kurz: alles gut.', quotaLeft: MARKETING_MONTHLY_CAP - 1 });
    expect(deps.incrementMonthlyCount).toHaveBeenCalledTimes(1);
    expect(deps.writeActivity).toHaveBeenCalledTimes(1);
    const doc = deps.writeActivity.mock.calls[0][0] as Record<string, unknown>;
    expect(doc).toMatchObject({ tenants: ['kring'], scope: 'marketing-agent', action: 'summarize', payload: 'p1', roleNeeded: 'admin' });
    expect(JSON.stringify(doc)).not.toContain('Ruderclub');
  });

  it('draftFollowUp: returns subject and html body', async () => {
    const { ops, deps } = setup({ gemini: JSON.stringify({ subject: 'Danke', body: 'Hallo Anna\n\nBis bald' }) });
    const res = await ops['draftFollowUp'](req({ prospectKey: 'p1', kind: 'after-demo', hint: 'Preise nennen' }));
    expect(res).toEqual({ subject: 'Danke', body: '<p>Hallo Anna</p><p>Bis bald</p>', quotaLeft: MARKETING_MONTHLY_CAP - 1 });
    expect(deps.incrementMonthlyCount).toHaveBeenCalledTimes(1);
  });

  it('draftFollowUp: invalid Gemini JSON → internal, not counted', async () => {
    const { ops, deps } = setup({ gemini: 'kein json' });
    await expect(ops['draftFollowUp'](req({ prospectKey: 'p1', kind: 'after-demo' }))).rejects.toMatchObject({ code: 'internal' });
    expect(deps.incrementMonthlyCount).not.toHaveBeenCalled();
    expect(deps.writeActivity).not.toHaveBeenCalled();
  });

  it('a Gemini failure → unavailable, not counted', async () => {
    const { ops, deps } = setup();
    deps.generate.mockRejectedValueOnce(new Error('quota'));
    await expect(ops['summarize'](req({ prospectKey: 'p1' }))).rejects.toMatchObject({ code: 'unavailable' });
    expect(deps.incrementMonthlyCount).not.toHaveBeenCalled();
  });

  it('enrichFromWebsite: a website error → error, count not incremented, Gemini not called', async () => {
    const { ops, deps } = setup({
      website: async () => { throw new HttpsError('failed-precondition', 'Die Website konnte nicht gelesen werden.', { reason: 'blocked' }); },
    });
    await expect(ops['enrichFromWebsite'](req({ prospectKey: 'p1', url: 'https://10.0.0.1/' }))).rejects.toMatchObject({ code: 'failed-precondition' });
    expect(deps.generate).not.toHaveBeenCalled();
    expect(deps.incrementMonthlyCount).not.toHaveBeenCalled();
    expect(deps.writeActivity).not.toHaveBeenCalled();
  });

  it('enrichFromWebsite: success returns the suggested fields, counts once, one audit doc', async () => {
    const { ops, deps } = setup({ gemini: JSON.stringify({ name: 'Ruderclub X', segment: 'club', city: 'Meilen', email: 'info@rcx.ch' }) });
    const res = await ops['enrichFromWebsite'](req({ prospectKey: 'p1', url: 'rcx.ch' }));
    expect(res).toEqual({ fields: { name: 'Ruderclub X', segment: 'club', city: 'Meilen', website: 'https://rcx.ch/' }, email: 'info@rcx.ch', quotaLeft: MARKETING_MONTHLY_CAP - 1 });
    expect(deps.readWebsite).toHaveBeenCalledWith('https://rcx.ch/', { tenantId: 'kring', uid: 'u1', isAdmin: true });
    expect(deps.incrementMonthlyCount).toHaveBeenCalledTimes(1);
    expect(deps.writeActivity).toHaveBeenCalledTimes(1);
  });

  it('enrichFromWebsite: an url is required', async () => {
    const { ops } = setup();
    await expect(ops['enrichFromWebsite'](req({ prospectKey: 'p1' }))).rejects.toMatchObject({ code: 'invalid-argument' });
  });
});

describe('marketingAgent op inviteToNewsletter', () => {
  const T = 'kring';
  const base = (): Store => ({
    'groups/nl1': { name: 'Kring News', kind: 'newsletter', isArchived: false, tenants: [T] },
    'groups/old': { name: 'Alt', kind: 'newsletter', isArchived: true, tenants: [T] },
    'groups/other': { name: 'Fremd', kind: 'newsletter', isArchived: false, tenants: ['scs'] },
    'addresses/a1': { parentKey: 'prospect.p1', addressChannel: 'email', email: 'anna@verein.ch', isFavorite: true, isArchived: false, tenants: [T] },
  });
  const signups = (store: Store) => Object.entries(store).filter(([k]) => k.startsWith('newsletterSignups/'));

  it('a withdrawn prospect is refused by the caller gate', async () => {
    const { ops } = setup({ store: base(), prospect: prospect({ status: 'withdrawn' }) });
    await expect(ops['inviteToNewsletter'](req({ prospectKey: 'p1', groupKey: 'nl1' }))).rejects.toMatchObject({ code: 'failed-precondition' });
  });

  it('no e-mail address → failed-precondition no-email', async () => {
    const store = base();
    delete store['addresses/a1'];
    const { ops } = setup({ store });
    const err = await ops['inviteToNewsletter'](req({ prospectKey: 'p1', groupKey: 'nl1' })).catch((e) => e);
    expect(err).toMatchObject({ code: 'failed-precondition', details: { reason: 'no-email' } });
    expect(signups(store)).toHaveLength(0);
  });

  it.each(['old', 'other', 'missing', ''])('group "%s" (archived, foreign, unknown, empty) → no-group', async (groupKey) => {
    const store = base();
    const { ops } = setup({ store });
    const err = await ops['inviteToNewsletter'](req({ prospectKey: 'p1', groupKey })).catch((e) => e);
    expect(err).toMatchObject({ code: 'failed-precondition', details: { reason: 'no-group' } });
    expect(signups(store)).toHaveLength(0);
  });

  it('an active subscription of that address in that group → already-subscribed, no signup', async () => {
    const store = base();
    store['addresses/pa'] = { parentKey: 'person.pe1', addressChannel: 'email', email: 'anna@verein.ch', isArchived: false, tenants: [T] };
    store['newsletterSubscriptions/s1'] = { tenants: [T], personKey: 'pe1', groupKey: 'nl1', dateOfExit: '', isArchived: false };
    const { ops } = setup({ store });
    await expect(ops['inviteToNewsletter'](req({ prospectKey: 'p1', groupKey: 'nl1' }))).resolves.toEqual({ state: 'already-subscribed' });
    expect(signups(store)).toHaveLength(0);
  });

  it('an ended subscription does not count: a signup is created', async () => {
    const store = base();
    store['addresses/pa'] = { parentKey: 'person.pe1', addressChannel: 'email', email: 'anna@verein.ch', isArchived: false, tenants: [T] };
    store['newsletterSubscriptions/s1'] = { tenants: [T], personKey: 'pe1', groupKey: 'nl1', dateOfExit: '20260101', isArchived: false };
    const { ops } = setup({ store });
    await expect(ops['inviteToNewsletter'](req({ prospectKey: 'p1', groupKey: 'nl1' }))).resolves.toEqual({ state: 'invited' });
  });

  it('a pending signup of the same mailbox mailed in the last 24 h → recently-invited, no second signup', async () => {
    const store = base();
    // NOW = 2026-12-04 10:00 UTC = 11:00 Zurich wall clock (the store dates)
    store['newsletterSignups/x1'] = {
      tenants: [T], groupKey: 'nl1', email: 'anna+news@verein.ch', mailboxKey: 'anna@verein.ch', state: 'pending',
      createdAt: '20261204080000', mailedAt: '20261204080000', expiresAt: '20261211080000',
    };
    const { ops } = setup({ store });
    await expect(ops['inviteToNewsletter'](req({ prospectKey: 'p1', groupKey: 'nl1' }))).resolves.toEqual({ state: 'recently-invited' });
    expect(signups(store)).toHaveLength(1);
  });

  it('an old pending signup (mailed two days ago) does not block a new one', async () => {
    const store = base();
    store['newsletterSignups/x1'] = {
      tenants: [T], groupKey: 'nl1', email: 'anna@verein.ch', mailboxKey: 'anna@verein.ch', state: 'pending',
      createdAt: '20261202080000', mailedAt: '20261202080000', expiresAt: '20261209080000',
    };
    const { ops } = setup({ store });
    await expect(ops['inviteToNewsletter'](req({ prospectKey: 'p1', groupKey: 'nl1' }))).resolves.toEqual({ state: 'invited' });
    expect(signups(store)).toHaveLength(2);
  });

  it('otherwise: one signup with prospectKey, names from the contact, formKey empty; no quota, no activity, no Gemini', async () => {
    const store = base();
    const { ops, deps } = setup({ store, prospect: prospect({ contactName: 'Anna Maria Muster' }) });
    await expect(ops['inviteToNewsletter'](req({ prospectKey: 'p1', groupKey: 'nl1' }))).resolves.toEqual({ state: 'invited' });
    const created = signups(store);
    expect(created).toHaveLength(1);
    expect(created[0][1]).toMatchObject({
      tenants: [T], groupKey: 'nl1', formKey: '', prospectKey: 'p1', firstName: 'Anna', lastName: 'Maria Muster',
      email: 'anna@verein.ch', state: 'pending',
    });
    expect(deps.checkWindow).not.toHaveBeenCalled();
    expect(deps.getMonthlyCount).not.toHaveBeenCalled();
    expect(deps.incrementMonthlyCount).not.toHaveBeenCalled();
    expect(deps.writeActivity).not.toHaveBeenCalled();
    expect(deps.generate).not.toHaveBeenCalled();
  });
});

describe('marketingAgent op draftNewsletter', () => {
  const T = 'kring';
  const base = (): Store => ({
    'groups/nl1': { name: 'Kring News', kind: 'newsletter', isArchived: false, tenants: [T] },
    'sections/a1': {
      type: 'article', tenants: [T], isArchived: false, state: 'published', title: 'Neue Agenda',
      content: { htmlContent: '<p>Die Agenda kann jetzt Kurse. Fragen an support@kring.ch</p>' }, properties: { datePublished: '20261201' },
    },
    'sections/a2': {
      type: 'article', tenants: [T], isArchived: false, state: 'published', title: 'Logbuch',
      content: { htmlContent: '' }, properties: { blocks: [{ id: 'b1', type: 'text', html: '<p>Das Logbuch zählt Kilometer.</p>' }] },
    },
    'sections/foreign': { type: 'article', tenants: ['scs'], isArchived: false, title: 'Fremd', content: { htmlContent: '<p>x</p>' } },
    'sections/hero': { type: 'hero', tenants: [T], isArchived: false, title: 'Kein Artikel', content: { htmlContent: '' } },
    'sections/draft': { type: 'article', tenants: [T], isArchived: false, state: 'draft', title: 'Entwurf', content: { htmlContent: '<p>y</p>' } },
  });
  const GEMINI = JSON.stringify({ subject: 'Neu bei Kring', blocks: [{ title: 'Agenda', body: 'Kurse\n\nund mehr' }] });

  it('refuses a non-admin, nothing counted', async () => {
    const { ops, deps } = setup({ store: base(), user: { ...ADMIN, roles: { privileged: true } } });
    await expect(ops['draftNewsletter'](req({ groupKey: 'nl1', articleKeys: ['a1'] }))).rejects.toMatchObject({ code: 'permission-denied' });
    expect(deps.checkWindow).not.toHaveBeenCalled();
    expect(deps.generate).not.toHaveBeenCalled();
  });

  // final review 1.192 M3: the op drafts the platform's own newsletter from its own `kring` articles only
  it('refuses an admin of another tenant, without the article reason, nothing counted', async () => {
    const store = {
      ...base(),
      'groups/scsnl': { name: 'SCS News', kind: 'newsletter', isArchived: false, tenants: ['scs'] },
      'sections/scs1': { type: 'article', tenants: ['scs'], isArchived: false, state: 'published', title: 'Regatta', content: { htmlContent: '<p>z</p>' } },
    };
    const { ops, deps } = setup({ store, user: { ...ADMIN, tenants: ['scs'] } });
    const err = await ops['draftNewsletter'](req({ groupKey: 'scsnl', articleKeys: ['scs1'] })).catch((e) => e);
    expect(err).toMatchObject({ code: 'permission-denied' });
    expect(err.details?.reason).toBeUndefined();
    expect(deps.checkWindow).not.toHaveBeenCalled();
    expect(deps.generate).not.toHaveBeenCalled();
  });

  it('refuses an unauthenticated call', async () => {
    const { ops } = setup({ store: base() });
    await expect(ops['draftNewsletter'](req({ groupKey: 'nl1', articleKeys: ['a1'] }, null))).rejects.toMatchObject({ code: 'unauthenticated' });
  });

  it.each([
    ['no articles and an empty hint', { groupKey: 'nl1', articleKeys: [], hint: '  ' }],
    ['no articles and no hint', { groupKey: 'nl1' }],
    ['more than five articles', { groupKey: 'nl1', articleKeys: ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'] }],
    ['an article key that is not text', { groupKey: 'nl1', articleKeys: [7] }],
    ['a hint that is not text', { groupKey: 'nl1', articleKeys: ['a1'], hint: 3 }],
  ])('%s → invalid-argument before the quota check', async (_label, data) => {
    const { ops, deps } = setup({ store: base() });
    await expect(ops['draftNewsletter'](req(data))).rejects.toMatchObject({ code: 'invalid-argument' });
    expect(deps.checkWindow).not.toHaveBeenCalled();
    expect(deps.getMonthlyCount).not.toHaveBeenCalled();
    expect(deps.generate).not.toHaveBeenCalled();
  });

  it('an unknown or foreign newsletter group → failed-precondition no-group, no quota', async () => {
    const { ops, deps } = setup({ store: base() });
    const err = await ops['draftNewsletter'](req({ groupKey: 'nope', articleKeys: ['a1'] })).catch((e) => e);
    expect(err).toMatchObject({ code: 'failed-precondition', details: { reason: 'no-group' } });
    expect(deps.checkWindow).not.toHaveBeenCalled();
  });

  it.each(['foreign', 'hero', 'missing', 'draft'])('article "%s" (foreign tenant, not an article, unknown, unpublished) → permission-denied, no quota', async (key) => {
    const { ops, deps } = setup({ store: base() });
    // M5: the client shows the article text only for this reason
    await expect(ops['draftNewsletter'](req({ groupKey: 'nl1', articleKeys: ['a1', key] }))).rejects.toMatchObject({ code: 'permission-denied', details: { reason: 'article' } });
    expect(deps.checkWindow).not.toHaveBeenCalled();
    expect(deps.generate).not.toHaveBeenCalled();
  });

  it(`monthly count ${MARKETING_MONTHLY_CAP} → resource-exhausted, Gemini not called`, async () => {
    const { ops, deps } = setup({ store: base(), count: MARKETING_MONTHLY_CAP });
    await expect(ops['draftNewsletter'](req({ groupKey: 'nl1', articleKeys: ['a1'] }))).rejects.toMatchObject({ code: 'resource-exhausted' });
    expect(deps.getMonthlyCount).toHaveBeenCalledWith('marketing-agent:kring', expect.any(Number));
    expect(deps.generate).not.toHaveBeenCalled();
    expect(deps.incrementMonthlyCount).not.toHaveBeenCalled();
  });

  it('success: one count, parsed html blocks, an audit row without a prospect key', async () => {
    const { ops, deps } = setup({ store: base(), gemini: GEMINI });
    const res = await ops['draftNewsletter'](req({ groupKey: 'nl1', articleKeys: ['a1', 'a2'], hint: 'Kurz halten, an info@x.ch' }));
    expect(res).toEqual({
      subject: 'Neu bei Kring', blocks: [{ title: 'Agenda', html: '<p>Kurse</p><p>und mehr</p>' }], quotaLeft: MARKETING_MONTHLY_CAP - 1,
    });
    expect(deps.incrementMonthlyCount).toHaveBeenCalledTimes(1);
    expect(deps.writeActivity).toHaveBeenCalledTimes(1);
    expect(deps.writeActivity.mock.calls[0][0]).toMatchObject({
      tenants: [T], scope: 'marketing-agent', action: 'draftNewsletter', payload: 'newsletter:nl1', roleNeeded: 'admin',
    });
    const prompt = deps.generate.mock.calls[0][1] as string;
    expect(prompt).toContain('Die Agenda kann jetzt Kurse.');
    expect(prompt).toContain('Das Logbuch zählt Kilometer.');
    expect(prompt).toContain('Kurz halten');
    expect(prompt).not.toMatch(/\S+@\S+/);
    expect(deps.readProspect).not.toHaveBeenCalled();
  });

  it('a hint alone is enough', async () => {
    const { ops, deps } = setup({ store: base(), gemini: GEMINI });
    await expect(ops['draftNewsletter'](req({ groupKey: 'nl1', hint: 'Sommerpause' }))).resolves.toMatchObject({ subject: 'Neu bei Kring' });
    expect(deps.incrementMonthlyCount).toHaveBeenCalledTimes(1);
  });

  it('invalid Gemini JSON → internal, not counted', async () => {
    const { ops, deps } = setup({ store: base(), gemini: '{"subject":"x","blocks":[]}' });
    await expect(ops['draftNewsletter'](req({ groupKey: 'nl1', articleKeys: ['a1'] }))).rejects.toMatchObject({ code: 'internal' });
    expect(deps.incrementMonthlyCount).not.toHaveBeenCalled();
    expect(deps.writeActivity).not.toHaveBeenCalled();
  });
});

describe('marketingAgent ops — without Gemini', () => {
  const T = 'kring';
  const store = (): Store => ({
    'groups/nl1': { name: 'Kring News', kind: 'newsletter', isArchived: false, tenants: [T] },
    'sections/a1': {
      type: 'article', tenants: [T], isArchived: false, state: 'published', title: 'Neue Agenda',
      content: { htmlContent: '<p>Die Agenda kann jetzt Kurse.</p>' }, properties: { datePublished: '20261201' },
    },
  });
  const TIMELINE = [{ date: '20261210101500', kind: 'call', text: 'Interesse am Kalender' }];
  const FACTS = { name: 'Ruderclub Muster', city: 'Stäfa', email: 'info@muster.ch', phone: '', description: '' };

  /** Both ways into the fallback: Gemini blocked up front, or Google refusing in between (generate → undefined). */
  const ways: [string, { blocked?: boolean }][] = [['blocked', { blocked: true }], ['refused by Google', {}]];

  describe.each(ways)('%s', (_name, opts) => {
    const make = (extra: Parameters<typeof setup>[0] = {}) => {
      const s = setup({ ...opts, store: store(), ...extra });
      s.deps.readTimeline.mockResolvedValue(TIMELINE as never);
      s.deps.generate.mockImplementation(async () => undefined);
      return s;
    };

    it('summarize: the latest entries, withoutAi, nothing counted, the quota unchanged, one audit row', async () => {
      const { ops, deps } = make({ count: 3 });
      const res = await ops['summarize'](req({ prospectKey: 'p1' }));
      expect(res).toEqual({ summary: 'Letzte Einträge:\n10.12.2026, Anruf: Interesse am Kalender', quotaLeft: MARKETING_MONTHLY_CAP - 3, withoutAi: true });
      expect(deps.incrementMonthlyCount).not.toHaveBeenCalled();
      expect(deps.writeActivity).toHaveBeenCalledTimes(1);
      expect(deps.checkWindow).toHaveBeenCalledTimes(1);
    });

    it('draftFollowUp: the fixed text with the contact name, the hint is not in it', async () => {
      const { ops, deps } = make();
      const res = await ops['draftFollowUp'](req({ prospectKey: 'p1', kind: 'after-demo', hint: 'Preise nennen' })) as Record<string, unknown>;
      expect(res['body']).toContain('<p>Guten Tag Anna</p>');
      expect(res['body']).not.toContain('Preise');
      expect(res).toMatchObject({ withoutAi: true, quotaLeft: MARKETING_MONTHLY_CAP });
      expect(deps.incrementMonthlyCount).not.toHaveBeenCalled();
      expect(deps.writeActivity).toHaveBeenCalledTimes(1);
    });

    it('enrichFromWebsite: the facts of the site, withoutAi, nothing counted', async () => {
      const { ops, deps } = make({ facts: async () => FACTS });
      const res = await ops['enrichFromWebsite'](req({ prospectKey: 'p1', url: 'muster.ch' }));
      expect(res).toEqual({
        fields: { name: 'Ruderclub Muster', city: 'Stäfa', website: 'https://muster.ch/' }, email: 'info@muster.ch', quotaLeft: MARKETING_MONTHLY_CAP, withoutAi: true,
      });
      expect(deps.readSiteFacts).toHaveBeenCalledWith('https://muster.ch/');
      expect(deps.incrementMonthlyCount).not.toHaveBeenCalled();
      expect(deps.writeActivity).toHaveBeenCalledTimes(1);
    });

    it('enrichFromWebsite: the errors of reading the site are the same', async () => {
      const { ops, deps } = make({ facts: async () => { throw new HttpsError('failed-precondition', 'Die Website konnte nicht gelesen werden.', { reason: 'robots' }); } });
      await expect(ops['enrichFromWebsite'](req({ prospectKey: 'p1', url: 'muster.ch' }))).rejects.toMatchObject({ code: 'failed-precondition', details: { reason: 'robots' } });
      expect(deps.writeActivity).not.toHaveBeenCalled();
    });

    it('draftNewsletter: one block per article, withoutAi, nothing counted, no link without a known site', async () => {
      const { ops, deps } = make();
      const res = await ops['draftNewsletter'](req({ groupKey: 'nl1', articleKeys: ['a1'], hint: 'Sommer' }));
      expect(res).toEqual({
        subject: 'Neue Agenda', blocks: [{ title: 'Neue Agenda', html: '<p>Die Agenda kann jetzt Kurse.</p>' }], quotaLeft: MARKETING_MONTHLY_CAP, withoutAi: true,
      });
      expect(deps.incrementMonthlyCount).not.toHaveBeenCalled();
      expect(deps.writeActivity.mock.calls[0][0]).toMatchObject({ action: 'draftNewsletter', payload: 'newsletter:nl1' });
    });

    it('draftNewsletter: a hint alone becomes the subject of an empty draft', async () => {
      const { ops } = make();
      await expect(ops['draftNewsletter'](req({ groupKey: 'nl1', hint: 'Sommerpause' }))).resolves.toEqual({
        subject: 'Sommerpause', blocks: [], quotaLeft: MARKETING_MONTHLY_CAP, withoutAi: true,
      });
    });

    it('the window check and the access checks still apply', async () => {
      const { ops, deps } = make();
      deps.checkWindow.mockRejectedValueOnce(new HttpsError('resource-exhausted', 'slow down'));
      await expect(ops['summarize'](req({ prospectKey: 'p1' }))).rejects.toMatchObject({ code: 'resource-exhausted' });
      expect(deps.writeActivity).not.toHaveBeenCalled();
      const other = make({ user: { ...ADMIN, roles: { privileged: true } } });
      await expect(other.ops['summarize'](req({ prospectKey: 'p1' }))).rejects.toMatchObject({ code: 'permission-denied' });
    });
  });

  it('blocked: the monthly cap used up does not matter', async () => {
    const { ops, deps } = setup({ blocked: true, store: store(), count: MARKETING_MONTHLY_CAP });
    await expect(ops['summarize'](req({ prospectKey: 'p1' }))).resolves.toMatchObject({ withoutAi: true, quotaLeft: 0 });
    expect(deps.generate).not.toHaveBeenCalled();
  });

  it('not blocked: the monthly cap used up still refuses, also when Google would refuse', async () => {
    const { ops, deps } = setup({ store: store(), count: MARKETING_MONTHLY_CAP });
    await expect(ops['summarize'](req({ prospectKey: 'p1' }))).rejects.toMatchObject({ code: 'resource-exhausted' });
    expect(deps.generate).not.toHaveBeenCalled();
  });

  it('blocked: Gemini and the cap check are not asked, the website is read once, for its facts only', async () => {
    const { ops, deps } = setup({ blocked: true, store: store(), count: MARKETING_MONTHLY_CAP });
    await ops['enrichFromWebsite'](req({ prospectKey: 'p1', url: 'muster.ch' }));
    expect(deps.isBlocked).toHaveBeenCalledWith({ tenantId: 'kring', uid: 'u1' });
    expect(deps.generate).not.toHaveBeenCalled();
    expect(deps.readWebsite).not.toHaveBeenCalled();
    expect(deps.readSiteFacts).toHaveBeenCalledTimes(1);
  });

  it('not blocked: the window is checked before the block, and the Gemini answer is used', async () => {
    const { ops, deps } = setup({ store: store() });
    await ops['summarize'](req({ prospectKey: 'p1' }));
    expect(deps.checkWindow.mock.invocationCallOrder[0]).toBeLessThan(deps.isBlocked.mock.invocationCallOrder[0]);
    expect(deps.generate).toHaveBeenCalledWith({ tenantId: 'kring', uid: 'u1' }, expect.any(String), undefined);
  });

  it('other Gemini errors keep their message and count nothing', async () => {
    const { ops, deps } = setup({ store: store() });
    deps.generate.mockRejectedValueOnce(new Error('500'));
    await expect(ops['draftNewsletter'](req({ groupKey: 'nl1', articleKeys: ['a1'] }))).rejects.toMatchObject({ code: 'unavailable' });
    expect(deps.incrementMonthlyCount).not.toHaveBeenCalled();
  });

  it('draftNewsletter: a website that cannot be read means no links, not a failed draft', async () => {
    const { ops, deps } = setup({ blocked: true, store: store() });
    const real = fakeDb(store());
    deps.db = (() => ({ collection: (name: string) => { if (name === 'websites') throw new Error('offline'); return real.collection(name); } })) as never;
    await expect(ops['draftNewsletter'](req({ groupKey: 'nl1', articleKeys: ['a1'] }))).resolves.toMatchObject({ withoutAi: true, subject: 'Neue Agenda' });
  });
});
