import { describe, expect, it } from 'vitest';
import { UhuHelperModel, UhuLibraryEntryModel, UhuReportModel, UhuRequestModel } from '@okr/shared-models';
import {
  UHU_BODY_MAX, UHU_REVIEW_NOTE_MAX, UHU_SUMMARY_MAX, UHU_VIDEO_URL_MAX, uhuLibraryEntryValidations, UHU_DESCRIPTION_MAX, UHU_INTRO_MAX, UHU_RATING_TEXT_MAX, UHU_THANKS_MAX, UHU_TITLE_MAX, UHU_TITLE_MIN,
  UHU_CONTACT_LABEL_MAX, UHU_CONTACT_MAX, uhuContactValidations,
  uhuHelperValidations, uhuRatingValidations, uhuReviewNoteValidations, uhuReportValidations, uhuRequestValidations, uhuThanksValidations,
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

describe('uhuLibraryEntryValidations', () => {
  const guide = Object.assign(new UhuLibraryEntryModel(), { kind: 'guide', title: 'Serie anlegen', body: '<p>Schritt 1</p>', topicKeys: ['calendar'] });
  const video = Object.assign(new UhuLibraryEntryModel(), { kind: 'video', title: 'Serie anlegen', videoUrl: 'https://youtu.be/dQw4w9WgXcQ', topicKeys: ['calendar'] });

  it('accepts a valid guide and a valid video', () => {
    expect(uhuLibraryEntryValidations(guide).hasErrors()).toBe(false);
    expect(uhuLibraryEntryValidations(video).hasErrors()).toBe(false);
    expect(uhuLibraryEntryValidations({ ...video, videoUrl: 'https://vimeo.com/123456789' }).hasErrors()).toBe(false);
  });
  it('caps the review note at 500 characters', () => {
    expect(UHU_REVIEW_NOTE_MAX).toBe(500);
    expect(uhuLibraryEntryValidations({ ...guide, reviewNote: 'x'.repeat(UHU_REVIEW_NOTE_MAX) }).hasErrors('reviewNote')).toBe(false);
    const tooLong = uhuLibraryEntryValidations({ ...guide, reviewNote: 'x'.repeat(UHU_REVIEW_NOTE_MAX + 1) });
    expect(tooLong.getErrors('reviewNote').some((e) => e.endsWith('reviewNoteTooLong'))).toBe(true);
  });
  it('requires a guide body within the limit', () => {
    expect(uhuLibraryEntryValidations({ ...guide, body: '' }).hasErrors('body')).toBe(true);
    expect(uhuLibraryEntryValidations({ ...guide, body: 'x'.repeat(UHU_BODY_MAX + 1) }).hasErrors('body')).toBe(true);
  });
  it('ignores a leftover body on a video entry', () => {
    expect(uhuLibraryEntryValidations({ ...video, body: 'x'.repeat(UHU_BODY_MAX + 1) }).hasErrors('body')).toBe(false);
  });
  it('requires a YouTube or Vimeo link for a video', () => {
    expect(uhuLibraryEntryValidations({ ...video, videoUrl: 'https://example.com/x' }).hasErrors('videoUrl')).toBe(true);
    expect(uhuLibraryEntryValidations({ ...video, state: 'review', videoUrl: '' }).hasErrors('videoUrl')).toBe(true);
    expect(uhuLibraryEntryValidations({ ...video, videoUrl: 'video-doc-key-1' }).hasErrors('videoUrl')).toBe(true);
  });
  it('lets a new video draft save without a source (the upload needs the saved entry)', () => {
    const draft = uhuLibraryEntryValidations({ ...video, okey: '', state: 'draft', videoUrl: '', videoDocumentKey: '' });
    expect(draft.hasErrors()).toBe(false);
    // an invalid link is still refused in a draft
    expect(uhuLibraryEntryValidations({ ...video, state: 'draft', videoUrl: 'https://example.com/x' }).hasErrors('videoUrl')).toBe(true);
  });
  it('requires a source once the video entry is submitted for review', () => {
    const inReview = uhuLibraryEntryValidations({ ...video, okey: 'e1', state: 'review', videoUrl: '', videoDocumentKey: '' });
    expect(inReview.getErrors('videoUrl').some((e) => e.endsWith('videoMissing'))).toBe(true);
  });
  it('requires a link or an uploaded video, never both', () => {
    const doc = 'uhu/library/e1/11111111-1111-1111-1111-111111111111.mp4';
    const missing = uhuLibraryEntryValidations({ ...video, state: 'review', videoUrl: '', videoDocumentKey: '' });
    expect(missing.getErrors('videoUrl').some((e) => e.endsWith('videoMissing'))).toBe(true);
    const both = uhuLibraryEntryValidations({ ...video, videoDocumentKey: doc });
    expect(both.getErrors('videoUrl').some((e) => e.endsWith('videoBoth'))).toBe(true);
  });
  it('accepts an uploaded video without a link', () => {
    const r = uhuLibraryEntryValidations({ ...video, videoUrl: '', videoDocumentKey: 'uhu/library/e1/11111111-1111-1111-1111-111111111111.mp4' });
    expect(r.hasErrors()).toBe(false);
  });
  it('never applies the video rules to a guide', () => {
    const r = uhuLibraryEntryValidations({ ...guide, videoUrl: '', videoDocumentKey: '' });
    expect(r.hasErrors('videoUrl')).toBe(false);
    expect(uhuLibraryEntryValidations({ ...guide, videoUrl: 'x', videoDocumentKey: 'y' }).hasErrors('videoUrl')).toBe(false);
  });
  it('caps a video link at the length the rules allow', () => {
    const base = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=';
    const atMax = base + '1'.repeat(UHU_VIDEO_URL_MAX - base.length);
    expect(uhuLibraryEntryValidations({ ...video, videoUrl: atMax }).hasErrors('videoUrl')).toBe(false);
    const tooLong = uhuLibraryEntryValidations({ ...video, videoUrl: atMax + '1' });
    expect(tooLong.getErrors('videoUrl').some((e) => e.endsWith('videoLinkTooLong'))).toBe(true);
    expect(uhuLibraryEntryValidations({ ...guide, videoUrl: atMax + '1' }).hasErrors('videoUrl')).toBe(false);
  });
  it('checks title, summary and topics', () => {
    expect(uhuLibraryEntryValidations({ ...guide, title: 'ab' }).hasErrors('title')).toBe(true);
    expect(uhuLibraryEntryValidations({ ...guide, title: 'x'.repeat(81) }).hasErrors('title')).toBe(true);
    expect(uhuLibraryEntryValidations({ ...guide, summary: 'x'.repeat(UHU_SUMMARY_MAX + 1) }).hasErrors('summary')).toBe(true);
    expect(uhuLibraryEntryValidations({ ...guide, topicKeys: [] }).hasErrors('topicKeys')).toBe(true);
  });
  it('allows free entries only', () => {
    expect(uhuLibraryEntryValidations({ ...guide, price: 500 }).hasErrors('price')).toBe(true);
  });
});

describe('uhuReviewNoteValidations', () => {
  it('requires a note and caps it', () => {
    expect(uhuReviewNoteValidations({ note: 'Bitte die Schritte nummerieren.' }).isValid()).toBe(true);
    expect(uhuReviewNoteValidations({ note: 'x'.repeat(UHU_REVIEW_NOTE_MAX) }).isValid()).toBe(true);
    expect(uhuReviewNoteValidations({ note: '  ' }).hasErrors('note')).toBe(true);
    expect(uhuReviewNoteValidations({ note: 'x'.repeat(UHU_REVIEW_NOTE_MAX + 1) }).hasErrors('note')).toBe(true);
  });
});
