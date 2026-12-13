import type { WebsiteReviewRow } from '@okr/cms-website-render';

import { WEBSITE_REVIEW_I18N_KEYS, WebsiteReviewI18n } from './website-i18n';
import { brokenLinkReason, filterReviewRows, hasUnpublishedChanges, reviewEditPatch } from './website-review.util';
import type { WebsiteReviewEditFormModel } from './website-review.validations';

const before: WebsiteReviewEditFormModel = { name: 'Seeclub', languages: ['de', 'en'], tagline: 'Rudern', taglineI18n: { en: 'Rowing' } };
const row = (o: Partial<WebsiteReviewRow>): WebsiteReviewRow => ({
  siteId: 'x', name: 'X', tenantId: 'x', url: null, isArchived: false, cookieBannerEnabled: false,
  pages: { impressum: null, privacy: null, terms: null, styleguide: null }, ...o,
});

describe('reviewEditPatch', () => {
  it('is empty when nothing changed', () => {
    expect(reviewEditPatch(before, { ...before, name: ' Seeclub ' })).toEqual({});
  });
  it('carries only the changed fields, trimmed', () => {
    expect(reviewEditPatch(before, { ...before, name: ' Seeclub Stäfa ', tagline: 'Rudern ' })).toEqual({ name: 'Seeclub Stäfa' });
    expect(reviewEditPatch(before, { ...before, languages: ['de', 'en', 'fr'] })).toEqual({ languages: ['de', 'en', 'fr'] });
  });
  it('sends the whole tagline map when one translation changed', () => {
    const after = { ...before, languages: ['de', 'en', 'it'], taglineI18n: { en: 'Rowing', it: ' Canottaggio ' } };
    expect(reviewEditPatch(before, after)).toEqual({ languages: ['de', 'en', 'it'], taglineI18n: { en: 'Rowing', it: 'Canottaggio' } });
  });
  it('drops a tagline typed for a language that is not offered', () => {
    expect(reviewEditPatch(before, { ...before, taglineI18n: { en: 'Rowing', fr: 'Aviron' } })).toEqual({});
  });
  it('keeps stored translations of languages not offered', () => {
    const stored = { ...before, taglineI18n: { en: 'Rowing', it: 'Canottaggio' } };
    expect(reviewEditPatch(stored, { ...stored })).toEqual({});
    expect(reviewEditPatch(stored, { ...stored, taglineI18n: { en: 'Rowing club', it: 'Canottaggio' } }))
      .toEqual({ taglineI18n: { en: 'Rowing club', it: 'Canottaggio' } });
    // unticking a language keeps its translation stored
    expect(reviewEditPatch(stored, { ...stored, languages: ['de'], taglineI18n: { en: 'Rowing', it: 'Canottaggio' } }))
      .toEqual({ languages: ['de'] });
  });
});

describe('filterReviewRows', () => {
  const rows = [row({ siteId: 'scs', name: 'Seeclub', tenantId: 'scs' }), row({ siteId: 'bkg', name: 'BKG', tenantId: 'bkg', isArchived: true })];
  it('hides archived rows unless asked', () => {
    expect(filterReviewRows(rows, '', false).map((r) => r.siteId)).toEqual(['scs']);
    expect(filterReviewRows(rows, '', true).map((r) => r.siteId)).toEqual(['scs', 'bkg']);
  });
  it('matches name, tenant or site id, ignoring case', () => {
    expect(filterReviewRows(rows, 'SEE', true).map((r) => r.siteId)).toEqual(['scs']);
    expect(filterReviewRows(rows, 'bkg', true).map((r) => r.siteId)).toEqual(['bkg']);
    expect(filterReviewRows(rows, 'zzz', true)).toEqual([]);
  });
});

describe('hasUnpublishedChanges', () => {
  it('is true only for a draft newer than the last publication', () => {
    expect(hasUnpublishedChanges({ draftChangedAt: '2026-12-02', lastPublishedAt: '2026-12-01' })).toBe(true);
    expect(hasUnpublishedChanges({ draftChangedAt: '2026-12-01', lastPublishedAt: '2026-12-02' })).toBe(false);
    expect(hasUnpublishedChanges({ lastPublishedAt: '2026-12-02' })).toBe(false);
    expect(hasUnpublishedChanges({ draftChangedAt: '2026-12-02' })).toBe(false);
  });
});

describe('brokenLinkReason', () => {
  // each signal answers its own key, so the test sees which text was picked
  const i18n = Object.fromEntries(Object.entries(WEBSITE_REVIEW_I18N_KEYS).map(([k, v]) => [k, () => (k === 'links_status' ? 'Status {status}' : v)])) as unknown as WebsiteReviewI18n;
  const link = { url: 'https://a.ch/x', foundOn: ['https://a.ch/'] };
  it('names an uncheckable link first', () => {
    expect(brokenLinkReason({ ...link, uncheckable: true, status: 403 }, i18n)).toBe(WEBSITE_REVIEW_I18N_KEYS.links_uncheckable);
  });
  it('fills the status', () => expect(brokenLinkReason({ ...link, status: 404 }, i18n)).toBe('Status 404'));
  it('words a known error code', () => {
    expect(brokenLinkReason({ ...link, error: 'dnsError' }, i18n)).toBe(WEBSITE_REVIEW_I18N_KEYS.links_error_dns);
    expect(brokenLinkReason({ ...link, error: 'blockedTarget' }, i18n)).toBe(WEBSITE_REVIEW_I18N_KEYS.links_error_blocked);
  });
  it('shows an unknown code as it is', () => expect(brokenLinkReason({ ...link, error: 'weird' }, i18n)).toBe('weird'));
});
