import { FormSection, ImplicitField, SectionModel, SectionType } from '@okr/shared-models';

import { baseSectionValidations } from './base-section.validations';
import { albumSectionValidations } from './album-section.validations';
import { articleSectionValidations } from './article-section.validations';
import { buttonSectionValidations } from './button-section.validations';
import { calendarSectionValidations } from './calendar-section.validations';
import { chartSectionValidations } from './chart-section.validations';
import { chatSectionValidations } from './chat-section.validations';
import { heroSectionValidations } from './hero-section.validations';
import { iframeSectionValidations } from './iframe-section.validations';
import { mapSectionValidations } from './map-section.validations';
import { journalTrackSectionValidations } from './journal-track-section.validations';
import { peopleSectionValidations } from './people-section.validations';
import { tableSectionValidations } from './table-section.validations';
import { trackerSectionValidations } from './tracker-section.validations';
import { videoSectionValidations } from './video-section.validations';
import { energySectionValidations } from './energy-section.validations';
import { counterSectionValidations } from './counter-section.validations';
import { contactSectionValidations } from './contact-section.validations';
import { footerSectionValidations } from './footer-section.validations';
import { weatherSectionValidations } from './weather-section.validations';
import { adventSectionValidations } from './advent-section.validations';
import { departuresSectionValidations } from './departures-section.validations';
import { tilesSectionValidations } from './tiles-section.validations';
import { formSectionValidations } from './form-section.validations';
import { newsSectionValidations } from './news-section.validations';
import { courseSectionValidations } from './course-section.validations';
import { eventsSectionValidations } from './events-section.validations';
import { testimonialSectionValidations } from './testimonial-section.validations';
import { imageMapSectionValidations } from './imagemap-section.validations';
import { beforeAfterSectionValidations } from './before-after-section.validations';

/**
 * What a suite may need besides the section itself. Most suites ignore it; the form section needs the
 * implicit fields of the form it points at (which the section does not hold) to require their values.
 */
export interface SectionValidationContext {
  formImplicitFields?: ImplicitField[];
}

/** A section vest suite: takes the section model (and the context) and returns the run result. */
export type SectionSuite = (model: SectionModel, context?: SectionValidationContext) => ReturnType<typeof baseSectionValidations>;

/**
 * Maps each section type to its vest suite. Types without a dedicated suite fall back to
 * {@link baseSectionValidations} via {@link getSectionValidationSuite}, so every section gets
 * at least base-field validation.
 */
export const SECTION_VALIDATION_SUITES: Partial<Record<SectionType, SectionSuite>> = {
  album: albumSectionValidations as SectionSuite,
  article: articleSectionValidations as SectionSuite,
  button: buttonSectionValidations as SectionSuite,
  cal: calendarSectionValidations as SectionSuite,
  chart: chartSectionValidations as SectionSuite,
  chat: chatSectionValidations as SectionSuite,
  hero: heroSectionValidations as SectionSuite,
  iframe: iframeSectionValidations as SectionSuite,
  map: mapSectionValidations as SectionSuite,
  people: peopleSectionValidations as SectionSuite,
  table: tableSectionValidations as SectionSuite,
  tracker: trackerSectionValidations as SectionSuite,
  track: journalTrackSectionValidations as SectionSuite,
  video: videoSectionValidations as SectionSuite,
  weather: weatherSectionValidations as SectionSuite,
  advent: adventSectionValidations as SectionSuite,
  departures: departuresSectionValidations as SectionSuite,
  energy: energySectionValidations as SectionSuite,
  counter: counterSectionValidations as SectionSuite,
  contact: contactSectionValidations as SectionSuite,
  footer: footerSectionValidations as SectionSuite,
  tiles: tilesSectionValidations as SectionSuite,
  news: newsSectionValidations as SectionSuite,
  events: eventsSectionValidations as SectionSuite,
  testimonial: testimonialSectionValidations as SectionSuite,
  imagemap: imageMapSectionValidations as SectionSuite,
  'before-after': beforeAfterSectionValidations as SectionSuite,
  course: courseSectionValidations as SectionSuite,
  form: ((model: SectionModel, context?: SectionValidationContext) =>
    formSectionValidations(model as FormSection, context?.formImplicitFields)) as SectionSuite
};

/** Returns the suite for a section type, falling back to base-section validation. */
export function getSectionValidationSuite(type: SectionType): SectionSuite {
  return SECTION_VALIDATION_SUITES[type] ?? (baseSectionValidations as SectionSuite);
}

/** Runs the appropriate vest suite for the given section and returns the result. */
export function validateSection(model: SectionModel, context?: SectionValidationContext): ReturnType<typeof baseSectionValidations> {
  return getSectionValidationSuite(model.type)(model, context);
}
