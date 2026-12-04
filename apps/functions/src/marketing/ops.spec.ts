import { describe, expect, it, vi } from 'vitest';
import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { ProspectModel } from '@okr/shared-models';

import { makeMarketingOps, MARKETING_MONTHLY_CAP, MARKETING_PROVIDER_ID, monthlyQuotaId, type MarketingDeps } from './ops';

vi.mock('firebase-admin/firestore', () => ({ getFirestore: vi.fn(), FieldValue: { serverTimestamp: () => 'ts' } }));

const ADMIN = { tenants: ['kring'], roles: { admin: true }, personKey: 'pers1', firstName: 'Bruno', lastName: 'K' };

function prospect(patch: Partial<ProspectModel> = {}): ProspectModel {
  return Object.assign(new ProspectModel('kring'), { okey: 'p1', name: 'Ruderclub Muster', contactName: 'Anna', ...patch });
}

function setup(opts: { user?: Record<string, unknown>; prospect?: ProspectModel; count?: number | Record<string, number>; gemini?: string; website?: () => Promise<unknown> } = {}) {
  const deps = {
    readUser: vi.fn(async () => opts.user ?? ADMIN),
    readProspect: vi.fn(async () => opts.prospect ?? prospect()),
    checkWindow: vi.fn(async () => undefined),
    getMonthlyCount: vi.fn(async (id: string) => (typeof opts.count === 'object' ? (opts.count[id] ?? 0) : (opts.count ?? 0))),
    incrementMonthlyCount: vi.fn(async () => undefined),
    readTimeline: vi.fn(async () => []),
    generate: vi.fn(async () => opts.gemini ?? 'Zusammenfassung'),
    readWebsite: vi.fn(opts.website ?? (async () => [{ url: 'https://verein.ch/', text: 'Ruderclub' }])),
    writeActivity: vi.fn(async () => undefined),
    now: () => Date.UTC(2026, 11, 4, 10),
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
