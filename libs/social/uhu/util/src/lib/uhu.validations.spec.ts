import { describe, expect, it } from 'vitest';
import { UhuHelperModel, UhuReportModel, UhuRequestModel } from '@okr/shared-models';
import {
  UHU_DESCRIPTION_MAX, UHU_INTRO_MAX, UHU_RATING_TEXT_MAX, UHU_THANKS_MAX, UHU_TITLE_MAX, UHU_TITLE_MIN,
  UHU_CONTACT_LABEL_MAX, UHU_CONTACT_MAX, uhuContactValidations,
  uhuHelperValidations, uhuRatingValidations, uhuReportValidations, uhuRequestValidations, uhuThanksValidations,
} from './uhu.validations';

const helper = (p: Partial<UhuHelperModel> = {}) =>
  Object.assign(new UhuHelperModel(), { topicKeys: ['t1'], conductAcceptedAt: '20261129120000' }, p);
const request = (p: Partial<UhuRequestModel> = {}) => Object.assign(new UhuRequestModel(), { title: 'Abo einrichten', description: 'x' }, p);

describe('uhuRequestValidations', () => {
  it('accepts valid and the bounds', () => {
    expect(uhuRequestValidations(request()).isValid()).toBe(true);
    expect(uhuRequestValidations(request({ title: 'x'.repeat(UHU_TITLE_MIN) })).isValid()).toBe(true);
    expect(uhuRequestValidations(request({ title: 'x'.repeat(UHU_TITLE_MAX), description: 'x'.repeat(UHU_DESCRIPTION_MAX) })).isValid()).toBe(true);
  });
  it('rejects title and description', () => {
    expect(uhuRequestValidations(request({ title: 'ab' })).hasErrors('title')).toBe(true);
    expect(uhuRequestValidations(request({ title: 'x'.repeat(81) })).hasErrors('title')).toBe(true);
    expect(uhuRequestValidations(request({ description: 'x'.repeat(2001) })).hasErrors('description')).toBe(true);
  });
});

describe('uhuHelperValidations', () => {
  it('accepts valid and the bound', () => {
    expect(uhuHelperValidations(helper()).isValid()).toBe(true);
    expect(uhuHelperValidations(helper({ intro: 'x'.repeat(UHU_INTRO_MAX) })).isValid()).toBe(true);
  });
  it('rejects a long intro', () => {
    expect(uhuHelperValidations(helper({ intro: 'x'.repeat(501) })).hasErrors('intro')).toBe(true);
  });
  it('1LS needs a topic and accepted rules; a default 2LS profile does not', () => {
    expect(uhuHelperValidations(helper({ topicKeys: [] })).hasErrors('topicKeys')).toBe(true);
    expect(uhuHelperValidations(helper({ conductAcceptedAt: '' })).hasErrors('conductAcceptedAt')).toBe(true);
    expect(uhuHelperValidations(helper({ level: '2ls', isDefault2ls: true, topicKeys: [], conductAcceptedAt: '' })).isValid()).toBe(true);
  });
});

describe('uhuThanksValidations', () => {
  it('caps the note', () => {
    expect(uhuThanksValidations('x'.repeat(UHU_THANKS_MAX)).isValid()).toBe(true);
    expect(uhuThanksValidations('x'.repeat(201)).hasErrors('note')).toBe(true);
  });
});

describe('uhuRatingValidations', () => {
  it('needs 1 to 5 stars and a short text', () => {
    expect(uhuRatingValidations({ stars: 1, text: '' }).isValid()).toBe(true);
    expect(uhuRatingValidations({ stars: 5, text: 'x'.repeat(UHU_RATING_TEXT_MAX) }).isValid()).toBe(true);
    expect(uhuRatingValidations({ stars: 0, text: '' }).hasErrors('stars')).toBe(true);
    expect(uhuRatingValidations({ stars: 6, text: '' }).hasErrors('stars')).toBe(true);
    expect(uhuRatingValidations({ stars: 3.5, text: '' }).hasErrors('stars')).toBe(true);
    expect(uhuRatingValidations({ stars: 3, text: 'x'.repeat(501) }).hasErrors('text')).toBe(true);
  });
});

describe('uhuReportValidations', () => {
  it('caps the text', () => {
    expect(uhuReportValidations(Object.assign(new UhuReportModel(), { text: 'x'.repeat(500) })).isValid()).toBe(true);
    expect(uhuReportValidations(Object.assign(new UhuReportModel(), { text: 'x'.repeat(501) })).hasErrors('text')).toBe(true);
  });
});

describe('uhuContactValidations', () => {
  it('requires a contact and caps contact and label', () => {
    expect(uhuContactValidations({ helperContact: 'a@b.ch', channel: 'email', label: '' }).isValid()).toBe(true);
    expect(uhuContactValidations({ helperContact: '  ', channel: 'email', label: '' }).hasErrors('helperContact')).toBe(true);
    expect(uhuContactValidations({ helperContact: 'x'.repeat(UHU_CONTACT_MAX + 1), channel: 'email', label: '' }).hasErrors('helperContact')).toBe(true);
    expect(uhuContactValidations({ helperContact: 'x', channel: 'external', label: 'y'.repeat(UHU_CONTACT_LABEL_MAX + 1) }).hasErrors('label')).toBe(true);
  });
});
