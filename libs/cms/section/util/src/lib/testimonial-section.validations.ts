import { each, enforce, omitWhen, staticSuite, test } from 'vest';

import { TestimonialSection } from '@okr/shared-models';

import { baseSectionValidations } from './base-section.validations';
import { isSectionCtaUrl } from './section-cta.util';

/** Field name of a testimonial field, so the error note stands under the very card that is wrong (spec 1.202 §3.1). */
export function testimonialEntryField(index: number, name: string): string {
  return `testimonial.i${index}.${name}`;
}

/** The index of the card a testimonial error belongs to; undefined for an error of the section. */
export function testimonialEntryIndex(field: string): number | undefined {
  const match = /^testimonial\.i(\d+)\./.exec(field);
  return match ? Number(match[1]) : undefined;
}

export const TESTIMONIAL_QUOTE_LENGTH = 500;
export const TESTIMONIAL_DETAIL_LENGTH = 2000;
export const TESTIMONIAL_NAME_LENGTH = 100;

/**
 * A card needs its quote and its author: without them the section leaves it out (`validTestimonials`), and a card the editor typed
 * should not silently vanish. Portrait and link must be web addresses the section can open.
 */
export const testimonialSectionValidations = staticSuite((model: TestimonialSection) => {
  baseSectionValidations(model);
  const config = model.properties;

  omitWhen(config?.layout === undefined, () => {
    test('testimonial.layout', 'invalidValue', () => {
      enforce(config?.layout === 'grid' || config?.layout === 'carousel').isTruthy();
    });
  });
  omitWhen(config?.columns === undefined, () => {
    test('testimonial.columns', 'invalidValue', () => {
      enforce(Number.isInteger(config?.columns) && (config?.columns ?? 0) >= 1 && (config?.columns ?? 0) <= 4).isTruthy();
    });
  });

  each(config?.entries ?? [], (entry, index) => {
    test(testimonialEntryField(index, 'quote'), 'required', () => {
      enforce(entry?.quote?.trim() ?? '').isNotEmpty();
    });
    test(testimonialEntryField(index, 'quote'), 'tooLong', () => {
      enforce((entry?.quote ?? '').length).lessThanOrEquals(TESTIMONIAL_QUOTE_LENGTH);
    });
    test(testimonialEntryField(index, 'authorName'), 'required', () => {
      enforce(entry?.authorName?.trim() ?? '').isNotEmpty();
    });
    test(testimonialEntryField(index, 'authorName'), 'tooLong', () => {
      enforce((entry?.authorName ?? '').length).lessThanOrEquals(TESTIMONIAL_NAME_LENGTH);
    });
    test(testimonialEntryField(index, 'authorRole'), 'tooLong', () => {
      enforce((entry?.authorRole ?? '').length).lessThanOrEquals(TESTIMONIAL_NAME_LENGTH);
    });
    test(testimonialEntryField(index, 'detail'), 'tooLong', () => {
      enforce((entry?.detail ?? '').length).lessThanOrEquals(TESTIMONIAL_DETAIL_LENGTH);
    });
    omitWhen(!entry?.imageUrl?.trim(), () => {
      test(testimonialEntryField(index, 'imageUrl'), 'invalidValue', () => {
        enforce(/^https:\/\//i.test(entry?.imageUrl?.trim() ?? '')).isTruthy();
      });
    });
    omitWhen(!entry?.link?.trim(), () => {
      test(testimonialEntryField(index, 'link'), 'invalidValue', () => {
        enforce(isSectionCtaUrl(entry?.link?.trim() ?? '')).isTruthy();
      });
    });
  });
});
