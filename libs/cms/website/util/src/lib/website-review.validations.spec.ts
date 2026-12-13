import {
  isWebsiteDomain, WebsiteAddFormModel, websiteAddValidations, WebsiteReviewEditFormModel, websiteReviewEditValidations,
  WEBSITE_NAME_LENGTH, WEBSITE_SITE_ID_LENGTH, WEBSITE_TAGLINE_LENGTH,
} from './website-review.validations';

const add = (o: Partial<WebsiteAddFormModel> = {}): WebsiteAddFormModel => ({
  tenantId: 'scs', siteId: 'scs-new', name: 'Seeclub', domain: '', languages: ['de'], ...o,
});
const edit = (o: Partial<WebsiteReviewEditFormModel> = {}): WebsiteReviewEditFormModel => ({
  name: 'Seeclub', languages: ['de', 'en'], tagline: '', taglineI18n: {}, ...o,
});

describe('websiteAddValidations', () => {
  it('accepts a valid site', () => expect(websiteAddValidations(add()).isValid()).toBe(true));

  it('requires a tenant', () => {
    expect(websiteAddValidations(add({ tenantId: '' })).hasErrors('tenantId')).toBe(true);
    expect(websiteAddValidations(add({ tenantId: '  ' })).hasErrors('tenantId')).toBe(true);
  });

  it('requires a siteId of lowercase letters, digits and dashes, at most 40', () => {
    expect(websiteAddValidations(add({ siteId: '' })).hasErrors('siteId')).toBe(true);
    for (const bad of ['Scs', 'scs_new', 'scs new', 'scs.ch', 'x'.repeat(WEBSITE_SITE_ID_LENGTH + 1)]) {
      expect(websiteAddValidations(add({ siteId: bad })).hasErrors('siteId')).toBe(true);
    }
    for (const ok of ['a', 'scs', 'la21staefa', 'my-site-2', 'x'.repeat(WEBSITE_SITE_ID_LENGTH)]) {
      expect(websiteAddValidations(add({ siteId: ok })).hasErrors('siteId')).toBe(false);
    }
  });

  it('requires a name of at most the cap', () => {
    expect(websiteAddValidations(add({ name: '' })).hasErrors('name')).toBe(true);
    expect(websiteAddValidations(add({ name: '   ' })).hasErrors('name')).toBe(true);
    expect(websiteAddValidations(add({ name: 'x'.repeat(WEBSITE_NAME_LENGTH + 1) })).hasErrors('name')).toBe(true);
  });

  it('takes an optional domain, with or without scheme', () => {
    for (const ok of ['', 'beispiel.ch', 'www.beispiel.ch', 'https://www.beispiel.ch', 'http://Beispiel.ch/', 'https://a.b.ch/x']) {
      expect(websiteAddValidations(add({ domain: ok })).hasErrors('domain')).toBe(false);
    }
    for (const bad of ['beispiel', 'ftp://beispiel.ch', 'https://', 'bei spiel.ch', 'https://user:pw@beispiel.ch', 'beispiel.ch:8080', '-x.ch']) {
      expect(websiteAddValidations(add({ domain: bad })).hasErrors('domain')).toBe(true);
    }
  });

  it('requires at least one language, de among them', () => {
    expect(websiteAddValidations(add({ languages: [] })).hasErrors('languages')).toBe(true);
    expect(websiteAddValidations(add({ languages: ['en'] })).hasErrors('languages')).toBe(true);
    expect(websiteAddValidations(add({ languages: ['de', 'fr'] })).isValid()).toBe(true);
  });
});

describe('isWebsiteDomain', () => {
  it('needs a hostname with a dot', () => {
    expect(isWebsiteDomain('localhost')).toBe(false);
    expect(isWebsiteDomain('seeclub.org')).toBe(true);
  });
});

describe('websiteReviewEditValidations', () => {
  it('accepts a valid edit', () => expect(websiteReviewEditValidations(edit(), ['de']).isValid()).toBe(true));

  it('requires a name', () => {
    expect(websiteReviewEditValidations(edit({ name: '' }), ['de']).hasErrors('name')).toBe(true);
  });

  it('only lets languages be added, never removed', () => {
    expect(websiteReviewEditValidations(edit({ languages: ['de'] }), ['de', 'en']).hasErrors('languages')).toBe(true);
    expect(websiteReviewEditValidations(edit({ languages: ['de', 'en', 'it'] }), ['de', 'en']).isValid()).toBe(true);
    expect(websiteReviewEditValidations(edit({ languages: [] }), []).hasErrors('languages')).toBe(true);
  });

  it('caps the tagline and its translations', () => {
    const long = 'x'.repeat(WEBSITE_TAGLINE_LENGTH + 1);
    expect(websiteReviewEditValidations(edit({ tagline: long }), ['de']).hasErrors('tagline')).toBe(true);
    const result = websiteReviewEditValidations(edit({ languages: ['de', 'en', 'fr'], taglineI18n: { en: long, fr: 'Aviron' } }), ['de']);
    expect(result.hasErrors('taglineI18n.en')).toBe(true);
    expect(result.hasErrors('taglineI18n.fr')).toBe(false);
    // a stored translation of a language no longer offered is neither shown nor validated
    expect(websiteReviewEditValidations(edit({ taglineI18n: { it: long } }), ['de']).isValid()).toBe(true);
    expect(websiteReviewEditValidations(edit({ taglineI18n: { en: 'Rowing club' } }), ['de']).isValid()).toBe(true);
  });
});
