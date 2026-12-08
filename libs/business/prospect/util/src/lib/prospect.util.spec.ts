import { signal } from '@angular/core';
import { describe, expect, it } from 'vitest';
import { NewsletterSubscriptionModel, ProspectMilestone, ProspectModel, ProspectStage, PROSPECT_STAGES } from '@okr/shared-models';
import {
  CRM_EDITABLE_FIELDS, countByStage, isAgentAllowed, isDue, isSourceEditable, isWritableSource, isStageChangeable, prospectStage, stageChangeText,
  CLAIM_MONTHS, canClaim, claimProspect, convertProspect, isClaimExpired, isInPool,
  isVisibleToPartner, releaseClaim, retentionDueDate, revokeConsent,
  milestonesOf, toggleMilestone, totalEffort, liveTenant, milestoneKindLabel,
  agentErrorKind, enrichmentChoice, enrichmentRows, sortByNextStep, newsletterState,
  canDraftNewsletter, newsletterArticleOptions, newsletterMailBlocks, NEWSLETTER_MAX_ARTICLES,
} from './prospect.util';

const TODAY = '20260807';
const IN_THREE_MONTHS = '20261107';

const prospect = (over: Partial<ProspectModel> = {}): ProspectModel =>
  Object.assign(new ProspectModel('kring'), { okey: 'p1', name: 'Turnverein Musterhausen' }, over);

const claimed = (over: Partial<ProspectModel> = {}): ProspectModel => prospect({
  status: 'claimed', claimedByPartnerKey: 'partnerA', claimedAt: TODAY,
  claimExpiresAt: IN_THREE_MONTHS, ...over,
});

describe('claiming is deal registration (§1, §3)', () => {
  it('claims an open lead and protects it for three months', () => {
    const result = claimProspect(prospect(), 'partnerA', TODAY);
    expect(result.ok).toBe(true);
    expect(result.prospect.status).toBe('claimed');
    expect(result.prospect.claimedByPartnerKey).toBe('partnerA');
    expect(result.prospect.claimExpiresAt).toBe(IN_THREE_MONTHS);
    expect(CLAIM_MONTHS).toBe(3);
  });

  it('refuses a second partner — first claim wins (§3)', () => {
    // C5 §6's acceptance case: partner B can no longer claim what partner A holds.
    const result = claimProspect(claimed(), 'partnerB', TODAY);
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('already-claimed');
  });

  it('leaves the record untouched when it refuses', () => {
    // Two partners racing must not both half-write. A refused claim returns the input verbatim.
    const held = claimed();
    expect(claimProspect(held, 'partnerB', TODAY).prospect).toBe(held);
  });

  it('never claims a withdrawn lead', () => {
    const result = claimProspect(prospect({ status: 'withdrawn', revokedAt: TODAY }), 'partnerA', TODAY);
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('withdrawn');
  });
});

describe('the three-month window (§3, §6)', () => {
  it('is not expired the day before', () => {
    expect(isClaimExpired(claimed(), '20261106')).toBe(false);
  });

  it('is expired on the day itself', () => {
    expect(isClaimExpired(claimed(), IN_THREE_MONTHS)).toBe(true);
  });

  it('reappears for both partners after three months without conversion', () => {
    const stale = claimed();
    expect(canClaim(stale, IN_THREE_MONTHS)).toBe(true);
    expect(isVisibleToPartner(stale, 'partnerB', IN_THREE_MONTHS)).toBe(true);
    expect(claimProspect(stale, 'partnerB', IN_THREE_MONTHS).ok).toBe(true);
  });

  it('is claimable again before the sweep has run — expiry is a fact about the date', () => {
    // The scheduled release job may lag; a partner asking on the right day must not be told no.
    expect(isInPool(claimed(), IN_THREE_MONTHS)).toBe(true);
  });
});

describe('release: expiry and early decline end differently on purpose', () => {
  it('marks an expired claim as expired', () => {
    expect(releaseClaim(claimed()).status).toBe('expired');
  });

  it('returns a declined lead straight to open', () => {
    // "gave it back" and "sat on it for three months" are different facts about the partner.
    expect(releaseClaim(claimed(), true).status).toBe('open');
  });

  it('clears the holder either way', () => {
    expect(releaseClaim(claimed()).claimedByPartnerKey).toBe('');
  });

  it('does nothing to a lead that is not claimed', () => {
    const open = prospect();
    expect(releaseClaim(open)).toBe(open);
  });
});

describe('conversion is observed, never self-declared (§7)', () => {
  it('converts on a metering push from the holder', () => {
    const converted = convertProspect(claimed(), 'partnerA', 'tvm', TODAY);
    expect(converted?.status).toBe('converted');
    expect(converted?.convertedTenantId).toBe('tvm');
  });

  it('refuses a push from a partner who does not hold the lead', () => {
    // The whole anti-self-declaration property: you cannot convert what you do not hold.
    expect(convertProspect(claimed(), 'partnerB', 'tvm', TODAY)).toBeUndefined();
  });

  it('refuses to convert an unclaimed lead', () => {
    expect(convertProspect(prospect(), 'partnerA', 'tvm', TODAY)).toBeUndefined();
  });

  it('takes a converted lead out of the pool for good', () => {
    const converted = convertProspect(claimed(), 'partnerA', 'tvm', TODAY);
    expect(isInPool(converted as ProspectModel, '20990101')).toBe(false);
  });
});

describe('a revocation beats an active claim, immediately (§7)', () => {
  it('withdraws the lead and names the partner to notify', () => {
    const { prospect: after, partnerToNotify } = revokeConsent(claimed(), TODAY);
    expect(after.status).toBe('withdrawn');
    expect(after.revokedAt).toBe(TODAY);
    expect(after.claimedByPartnerKey).toBe('');
    expect(partnerToNotify).toBe('partnerA');
  });

  it('has nobody to notify when the lead was never claimed', () => {
    expect(revokeConsent(prospect(), TODAY).partnerToNotify).toBe('');
  });

  it('hides a withdrawn lead from everyone, including its former holder', () => {
    const { prospect: after } = revokeConsent(claimed(), TODAY);
    expect(isVisibleToPartner(after, 'partnerA', TODAY)).toBe(false);
    expect(isInPool(after, TODAY)).toBe(false);
  });
});

describe('row-level visibility (§5)', () => {
  it('shows a partner the open pool', () => {
    expect(isVisibleToPartner(prospect(), 'partnerB', TODAY)).toBe(true);
  });

  it('shows a partner their own claim', () => {
    expect(isVisibleToPartner(claimed(), 'partnerA', TODAY)).toBe(true);
  });

  it("hides another partner's claim", () => {
    expect(isVisibleToPartner(claimed(), 'partnerB', TODAY)).toBe(false);
  });
});

describe('retention (§7) — 24 months from last contact', () => {
  it('is two years out', () => {
    expect(retentionDueDate('20260807')).toBe('20280807');
  });
});

describe('CRM helpers (1.192)', () => {
  it('prospectStage: legacy doc without stage is new; converted is customer', () => {
    const legacy = prospect();
    delete (legacy as Partial<ProspectModel>).stage;
    expect(prospectStage(legacy)).toBe('new');
    expect(prospectStage(prospect({ status: 'converted', stage: 'customer' }))).toBe('customer');
    expect(prospectStage(prospect({ stage: 'trial' }))).toBe('trial');
  });

  it('a converted lead with stage trial reads trial (stage wins once set by hand)', () => {
    expect(prospectStage(prospect({ status: 'converted', stage: 'trial' }))).toBe('trial');
  });

  it('a converted legacy lead without stage reads customer', () => {
    expect(prospectStage(prospect({ status: 'converted', stage: '' as ProspectStage }))).toBe('customer');
  });

  it('a converted lead may change its stage', () => {
    expect(isStageChangeable(prospect({ status: 'converted' }))).toBe(true);
  });

  it('self-signup source is not editable, manual ones are', () => {
    expect(isSourceEditable('self-signup')).toBe(false);
    expect(isSourceEditable('reference')).toBe(true);
  });

  it('a tenant-added source is writable, a function-written, empty or overlong one is not', () => {
    expect(isWritableSource('messe')).toBe(true);
    expect(isWritableSource('manual')).toBe(true);
    expect(isWritableSource('self-signup')).toBe(false);
    expect(isWritableSource('kring.ch')).toBe(false);
    expect(isWritableSource('')).toBe(false);
    expect(isWritableSource('x'.repeat(41))).toBe(false);
    expect(isWritableSource(undefined)).toBe(false);
  });

  it('isDue', () => {
    const today = '20260807';
    expect(isDue(prospect({ nextStepDate: '20260806' }), today)).toBe(true);
    expect(isDue(prospect({ nextStepDate: today }), today)).toBe(true);
    expect(isDue(prospect({ nextStepDate: '20260808' }), today)).toBe(false);
    expect(isDue(prospect({ nextStepDate: '' }), today)).toBe(false);
    expect(isDue(prospect({ nextStepDate: '20260806', status: 'withdrawn' }), today)).toBe(false);
    expect(isDue(prospect({ nextStepDate: '20260806', stage: 'lost' }), today)).toBe(false);
    expect(isDue(prospect({ nextStepDate: '20260806', isArchived: true }), today)).toBe(false);
  });

  it('isAgentAllowed', () => {
    expect(isAgentAllowed(prospect({ status: 'withdrawn' }))).toBe(false);
    expect(isAgentAllowed(prospect({ isArchived: true }))).toBe(false);
    expect(isAgentAllowed(prospect())).toBe(true);
  });

  it('isStageChangeable: only withdrawn or archived leads are fixed', () => {
    expect(isStageChangeable(prospect())).toBe(true);
    expect(isStageChangeable(prospect({ stage: 'demo' }))).toBe(true);
    expect(isStageChangeable(prospect({ status: 'withdrawn' }))).toBe(false);
    expect(isStageChangeable(prospect({ isArchived: true }))).toBe(false);
  });

  it('countByStage', () => {
    const counts = countByStage([
      prospect(), prospect({ stage: 'demo' }), prospect({ stage: 'demo' }),
      prospect({ status: 'converted', stage: 'customer' }), prospect({ stage: 'lost' }),
    ]);
    expect(counts.new).toBe(1);
    expect(counts.demo).toBe(2);
    expect(counts.customer).toBe(1);
    expect(counts.lost).toBe(1);
    expect(counts.trial).toBe(0);
    expect(Object.keys(counts)).toEqual([...PROSPECT_STAGES]);
  });

  it('stageChangeText', () => {
    const labels: Record<ProspectStage, string> = {
      new: 'Neu', contacted: 'Kontaktiert', demo: 'Demo', trial: 'Trial', customer: 'Kunde', lost: 'Verloren',
    };
    expect(stageChangeText('demo', 'trial', labels)).toBe('Stufe: Demo → Trial');
  });

  it('CRM_EDITABLE_FIELDS is the agreed list', () => {
    expect(CRM_EDITABLE_FIELDS).toEqual([
      'stage', 'lostReason', 'nextStep', 'nextStepDate', 'website', 'city', 'orgSize', 'enrichedAt',
      'summary', 'summaryAt', 'name', 'notes', 'tags', 'contactName', 'segment', 'index',
      'personKey', 'locationKey', 'source', 'milestones',
    ]);
  });
});

describe('marketing agent helpers (spec 1.192 §6)', () => {
  it('maps callable error codes to message kinds', () => {
    expect(agentErrorKind('functions/resource-exhausted')).toBe('quota');
    expect(agentErrorKind('failed-precondition')).toBe('not_allowed');
    expect(agentErrorKind('functions/permission-denied')).toBe('not_allowed');
    expect(agentErrorKind('functions/unavailable', 'summarize')).toBe('other');
    expect(agentErrorKind(undefined)).toBe('other');
  });

  // final review 1.192 M5: only the article refusal of draftNewsletter shows the article text
  it('reads a permission-denied with reason article as an article refusal, without it as not allowed', () => {
    expect(agentErrorKind('functions/permission-denied', 'draftNewsletter', 'article')).toBe('article');
    expect(agentErrorKind('functions/permission-denied', 'draftNewsletter')).toBe('not_allowed');
    expect(agentErrorKind('functions/permission-denied', 'summarize', 'article')).toBe('not_allowed');
  });

  it('reads an unreadable website as a website error, never as «nicht möglich»', () => {
    for (const reason of ['blocked', 'too-large', 'content-type', 'robots']) {
      expect(agentErrorKind('functions/failed-precondition', 'enrichFromWebsite', reason)).toBe('website');
    }
    expect(agentErrorKind('functions/unavailable', 'enrichFromWebsite', 'unreachable')).toBe('website');
  });

  it('keeps the caller gate and an assistant outage apart from the website', () => {
    // caller.ts: withdrawn or archived lead, no reason
    expect(agentErrorKind('functions/failed-precondition', 'enrichFromWebsite')).toBe('not_allowed');
    // ops.ts: Gemini down, no reason
    expect(agentErrorKind('functions/unavailable', 'enrichFromWebsite')).toBe('other');
    expect(agentErrorKind('functions/failed-precondition', 'summarize', 'blocked')).toBe('not_allowed');
  });

  it('maps an invalid website address to its own message', () => {
    expect(agentErrorKind('functions/invalid-argument', 'enrichFromWebsite')).toBe('url');
    expect(agentErrorKind('functions/invalid-argument', 'draftFollowUp')).toBe('other');
  });

  it('offers only new, non-empty suggestions', () => {
    const p = prospect({ city: 'Stäfa', website: '' });
    const rows = enrichmentRows(p, { fields: { name: 'Turnverein Musterhausen', city: 'Uster', website: 'https://tv.ch', orgSize: ' ' } });
    expect(rows).toEqual([
      { field: 'city', oldValue: 'Stäfa', newValue: 'Uster' },
      { field: 'website', oldValue: '', newValue: 'https://tv.ch' },
    ]);
  });

  it('skips an e-mail or phone the prospect already has', () => {
    const p = prospect();
    expect(enrichmentRows(p, { fields: {}, email: 'Info@TV.ch', phone: '044 123 45 67' }, ['info@tv.ch'], ['0441234567'])).toEqual([]);
    expect(enrichmentRows(p, { fields: {}, email: 'praesi@tv.ch' }, ['info@tv.ch'])).toEqual([
      { field: 'email', oldValue: 'info@tv.ch', newValue: 'praesi@tv.ch' },
    ]);
  });

  it('splits accepted rows into fields and contact data', () => {
    expect(enrichmentChoice([
      { field: 'city', oldValue: '', newValue: 'Uster' },
      { field: 'email', oldValue: '', newValue: 'a@b.ch' },
      { field: 'phone', oldValue: '', newValue: '044' },
    ])).toEqual({ fields: { city: 'Uster' }, email: 'a@b.ch', phone: '044' });
  });

  it('sorts by next step date, overdue first, undated last', () => {
    const ps = [prospect({ okey: 'a', name: 'B', nextStepDate: '' }), prospect({ okey: 'b', name: 'A', nextStepDate: '20260901' }),
      prospect({ okey: 'c', name: 'C', nextStepDate: '20260801' })];
    expect(sortByNextStep(ps).map(p => p.okey)).toEqual(['c', 'b', 'a']);
  });
});

describe('newsletterState', () => {
  const sub = (over: Partial<NewsletterSubscriptionModel> = {}) =>
    Object.assign(new NewsletterSubscriptionModel('kring'), { groupKey: 'nl1', dateOfExit: '' }, over);

  it('none without a subscription', () => expect(newsletterState([])).toBe('none'));
  it('active while a subscription has no exit date', () => expect(newsletterState([sub()])).toBe('active'));
  it('ended when every subscription has an exit date', () => {
    expect(newsletterState([sub({ dateOfExit: '20261101' }), sub({ dateOfExit: '20261102' })])).toBe('ended');
  });
  it('active beats ended', () => expect(newsletterState([sub({ dateOfExit: '20261101' }), sub()])).toBe('active'));
  it('an archived subscription counts as ended, not active', () => expect(newsletterState([sub({ isArchived: true })])).toBe('ended'));
  it('reads a legacy doc without dateOfExit as active', () => {
    expect(newsletterState([{ groupKey: 'nl1' } as unknown as NewsletterSubscriptionModel])).toBe('active');
  });
});

describe('agentErrorKind — newsletter invitation', () => {
  it('names the missing address and the unusable newsletter', () => {
    expect(agentErrorKind('functions/failed-precondition', 'inviteToNewsletter', 'no-email')).toBe('no_email');
    expect(agentErrorKind('failed-precondition', 'inviteToNewsletter', 'no-group')).toBe('no_group');
    expect(agentErrorKind('failed-precondition', 'inviteToNewsletter')).toBe('not_allowed');
  });
});

describe('newsletter draft (draftNewsletter)', () => {
  it('canDraftNewsletter: an article or a hint, at most five articles', () => {
    expect(canDraftNewsletter([], '')).toBe(false);
    expect(canDraftNewsletter([], '   ')).toBe(false);
    expect(canDraftNewsletter([], 'Sommerpause')).toBe(true);
    expect(canDraftNewsletter(['a1'], '')).toBe(true);
    expect(canDraftNewsletter(['1', '2', '3', '4', '5', '6'], 'x')).toBe(false);
    expect(NEWSLETTER_MAX_ARTICLES).toBe(5);
  });

  it('newsletterArticleOptions: the first ten as key, title and publication date', () => {
    const articles = Array.from({ length: 12 }, (_, i) => ({ okey: `a${i}`, title: `T${i}`, properties: { datePublished: `202612${String(i + 1).padStart(2, '0')}` } }));
    const options = newsletterArticleOptions(articles);
    expect(options).toHaveLength(10);
    expect(options[0]).toEqual({ key: 'a0', title: 'T0', date: '20261201' });
    expect(newsletterArticleOptions([{ okey: 'x', title: '', properties: undefined }])).toEqual([{ key: 'x', title: 'x', date: '' }]);
  });

  it('newsletterMailBlocks: one text block per drafted block, the title escaped as a heading', () => {
    let n = 0;
    const blocks = newsletterMailBlocks([{ title: 'A & <b>', html: '<p>x</p>' }, { title: '', html: '<p>y</p>' }], () => `id${++n}`);
    expect(blocks).toEqual([
      { id: 'id1', type: 'text', html: '<h2>A &amp; &lt;b&gt;</h2><p>x</p>' },
      { id: 'id2', type: 'text', html: '<p>y</p>' },
    ]);
  });

  it('agentErrorKind: a missing newsletter group of the draft', () => {
    expect(agentErrorKind('functions/failed-precondition', 'draftNewsletter', 'no-group')).toBe('no_group');
  });
});

describe('milestones (spec 1.209 §4.7)', () => {
  const ms = (kind: ProspectMilestone['kind'], over: Partial<ProspectMilestone> = {}): ProspectMilestone =>
    ({ kind, effortDays: 0, tenantId: '', dueDate: '', doneDate: '', ...over });

  it('milestonesOf reads a legacy doc as empty', () => {
    const p = new ProspectModel('kring');
    (p as unknown as { milestones?: unknown }).milestones = undefined;
    expect(milestonesOf(p)).toEqual([]);
  });

  it('milestonesOf sorts by kind order and dedupes, first wins', () => {
    const p = new ProspectModel('kring');
    p.milestones = [ms('live', { effortDays: 1 }), ms('website'), ms('live', { effortDays: 9 })];
    expect(milestonesOf(p).map((m) => m.kind)).toEqual(['website', 'live']);
    expect(milestonesOf(p)[1].effortDays).toBe(1);
  });

  it('toggleMilestone adds an empty entry and removes it again', () => {
    const added = toggleMilestone([], 'prototype');
    expect(added).toEqual([ms('prototype')]);
    expect(toggleMilestone(added, 'prototype')).toEqual([]);
  });

  it('toggleMilestone keeps delivery order', () => {
    expect(toggleMilestone([ms('live')], 'website').map((m) => m.kind)).toEqual(['website', 'live']);
  });

  it('totalEffort sums the days', () => {
    expect(totalEffort([ms('website', { effortDays: 1.5 }), ms('live', { effortDays: 3 })])).toBe(4.5);
    expect(totalEffort([])).toBe(0);
  });

  it('liveTenant needs both tenant and done date', () => {
    const p = new ProspectModel('kring');
    p.milestones = [ms('live', { tenantId: 'acme' })];
    expect(liveTenant(p)).toBeUndefined();
    p.milestones = [ms('live', { doneDate: '20261201' })];
    expect(liveTenant(p)).toBeUndefined();
    p.milestones = [ms('live', { tenantId: 'acme', doneDate: '20261201' })];
    expect(liveTenant(p)).toEqual({ tenantId: 'acme', doneDate: '20261201' });
  });
});

describe('milestoneKindLabel', () => {
  it('resolves each kind through its own label', () => {
    const i18n = {
      milestone_kind_website: signal('W'), milestone_kind_prototype: signal('P'),
      milestone_kind_migration: signal('M'), milestone_kind_live: signal('L'),
    };
    expect(['website', 'prototype', 'migration', 'live'].map(k => milestoneKindLabel(i18n, k as never))).toEqual(['W', 'P', 'M', 'L']);
  });
});
