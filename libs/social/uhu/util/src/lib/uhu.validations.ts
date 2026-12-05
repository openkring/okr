import { enforce, staticSuite, test } from 'vest';
import { parseVideoSource } from '@okr/content-document-util';
import { UhuHelperModel, UhuLibraryEntryModel, UhuReportModel, UhuRequestContact, UhuRequestModel } from '@okr/shared-models';
import { PFX } from './uhu-i18n';
import { hasUhuVideoSource } from './uhu-video.util';

export const UHU_TITLE_MIN = 3;
export const UHU_TITLE_MAX = 80;
export const UHU_DESCRIPTION_MAX = 2000;
export const UHU_INTRO_MAX = 500;
export const UHU_THANKS_MAX = 200;
export const UHU_RATING_TEXT_MAX = 500;
export const UHU_REPORT_TEXT_MAX = 500;
export const UHU_CONTACT_MAX = 200;
export const UHU_CONTACT_LABEL_MAX = 50;
export const UHU_SUMMARY_MAX = 300;
export const UHU_BODY_MAX = 20000;
/** the moderator's reason when a submitted entry is returned to draft */
export const UHU_REVIEW_NOTE_MAX = 500;
/** the rules cap `videoUrl` at 500 characters (firestore.rules, uhuLibraryAuthorOk) */
export const UHU_VIDEO_URL_MAX = 500;

const V = PFX + 'validation.';

/** The moderator's reason when returning a submitted entry to its author (the reject note modal). */
export interface UhuReviewNote {
  note: string;
}

export const uhuHelperValidations = staticSuite((model: UhuHelperModel) => {
  test('intro', V + 'introTooLong', () => {
    enforce(model.intro.length).lessThanOrEquals(UHU_INTRO_MAX);
  });
  test('topicKeys', V + 'topicRequired', () => {
    if (model.level === '1ls') enforce(model.topicKeys.length).greaterThan(0);
  });
  test('conductAcceptedAt', V + 'conductRequired', () => {
    if (model.level === '1ls') enforce(model.conductAcceptedAt).isNotEmpty();
  });
});

export const uhuRequestValidations = staticSuite((model: UhuRequestModel) => {
  test('title', V + 'titleTooShort', () => {
    enforce(model.title.trim().length).greaterThanOrEquals(UHU_TITLE_MIN);
  });
  test('title', V + 'titleTooLong', () => {
    enforce(model.title.length).lessThanOrEquals(UHU_TITLE_MAX);
  });
  test('description', V + 'descriptionTooLong', () => {
    enforce(model.description.length).lessThanOrEquals(UHU_DESCRIPTION_MAX);
  });
});

export const uhuThanksValidations = staticSuite((note: string) => {
  test('note', V + 'thanksTooLong', () => {
    enforce(note.length).lessThanOrEquals(UHU_THANKS_MAX);
  });
});

export const uhuRatingValidations = staticSuite((r: { stars: number; text: string }) => {
  test('stars', V + 'starsRange', () => {
    enforce(Number.isInteger(r.stars) && r.stars >= 1 && r.stars <= 5).isTruthy();
  });
  test('text', V + 'ratingTextTooLong', () => {
    enforce(r.text.length).lessThanOrEquals(UHU_RATING_TEXT_MAX);
  });
});

export const uhuReportValidations = staticSuite((model: UhuReportModel) => {
  test('text', V + 'reportTextTooLong', () => {
    enforce(model.text.length).lessThanOrEquals(UHU_REPORT_TEXT_MAX);
  });
});

export const uhuContactValidations = staticSuite((c: UhuRequestContact) => {
  test('helperContact', V + 'contactRequired', () => {
    enforce(c.helperContact.trim()).isNotEmpty();
  });
  test('helperContact', V + 'contactTooLong', () => {
    enforce(c.helperContact.length).lessThanOrEquals(UHU_CONTACT_MAX);
  });
  test('label', V + 'contactLabelTooLong', () => {
    enforce(c.label.length).lessThanOrEquals(UHU_CONTACT_LABEL_MAX);
  });
});

/** A video link is a YouTube or Vimeo link; an album key or video id of another kind does not count (spec 1.188 §10). */
function isHostedVideoLink(url: string): boolean {
  const source = parseVideoSource(url);
  return source?.kind === 'youtube' || source?.kind === 'vimeo';
}

export const uhuLibraryEntryValidations = staticSuite((model: UhuLibraryEntryModel) => {
  test('title', V + 'titleTooShort', () => {
    enforce(model.title.trim().length).greaterThanOrEquals(UHU_TITLE_MIN);
  });
  test('title', V + 'titleTooLong', () => {
    enforce(model.title.length).lessThanOrEquals(UHU_TITLE_MAX);
  });
  test('summary', V + 'summaryTooLong', () => {
    enforce(model.summary.length).lessThanOrEquals(UHU_SUMMARY_MAX);
  });
  test('topicKeys', V + 'topicRequired', () => {
    enforce(model.topicKeys.length).greaterThan(0);
  });
  test('body', V + 'bodyRequired', () => {
    if (model.kind === 'guide') enforce(model.body.trim()).isNotEmpty();
  });
  test('body', V + 'bodyTooLong', () => {
    // a video entry keeps no body (the store blanks it before save): a leftover from switching the kind never blocks it
    if (model.kind === 'guide') enforce(model.body.length).lessThanOrEquals(UHU_BODY_MAX);
  });
  test('videoUrl', V + 'videoMissing', () => {
    // only a video entry needs a source: a hosted link or an uploaded file. A draft may still lack it: the upload
    // needs the saved entry's key, so a new video entry is saved as a draft first; «Einreichen» requires the source.
    if (model.kind === 'video' && model.state !== 'draft') enforce(hasUhuVideoSource(model)).isTruthy();
  });
  test('videoUrl', V + 'videoBoth', () => {
    if (model.kind === 'video') enforce(model.videoUrl !== '' && model.videoDocumentKey !== '').isFalsy();
  });
  test('videoUrl', V + 'videoLinkInvalid', () => {
    // an uploaded video has no link: the link rules apply only while no file is attached
    // an empty link in a draft is the «no source yet» case above, not an invalid link
    if (model.kind === 'video' && model.videoDocumentKey === '' && !(model.state === 'draft' && model.videoUrl === '')) {
      enforce(isHostedVideoLink(model.videoUrl)).isTruthy();
    }
  });
  test('videoUrl', V + 'videoLinkTooLong', () => {
    // a guide keeps no video link (the store blanks it before save): a leftover never blocks it
    if (model.kind === 'video' && model.videoDocumentKey === '') enforce(model.videoUrl.length).lessThanOrEquals(UHU_VIDEO_URL_MAX);
  });
  test('reviewNote', V + 'reviewNoteTooLong', () => {
    enforce(model.reviewNote.length).lessThanOrEquals(UHU_REVIEW_NOTE_MAX);
  });
  test('price', V + 'priceFreeOnly', () => {
    enforce(model.price).equals(0);
  });
});

/** The reject note: required (the author needs to know what to change), at most `UHU_REVIEW_NOTE_MAX` characters. */
export const uhuReviewNoteValidations = staticSuite((model: UhuReviewNote) => {
  test('note', V + 'reviewNoteRequired', () => {
    enforce((model.note ?? '').trim()).isNotEmpty();
  });
  test('note', V + 'reviewNoteTooLong', () => {
    enforce((model.note ?? '').length).lessThanOrEquals(UHU_REVIEW_NOTE_MAX);
  });
});
