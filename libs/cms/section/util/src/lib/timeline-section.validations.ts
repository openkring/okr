import { enforce, omitWhen, staticSuite, test } from 'vest';

import { TIMELINE_COLORS, TimelineSection } from '@okr/shared-models';
import { classifyStoreDate, stringsValidations, stringValidations } from '@okr/shared-util-core';

import { baseSectionValidations } from './base-section.validations';
import { withTimelineDefaults } from './timeline-config.util';
import { timelineLinkKind } from './timeline-view.util';

/** The editor's `[maxLength]` bindings use these same constants. */
export const TIMELINE_TITLE_LENGTH = 80;
export const TIMELINE_SUBTITLE_LENGTH = 120;
export const TIMELINE_TEXT_LENGTH = 600;
export const TIMELINE_LINK_LENGTH = 500;

const SIZES = ['s', 'm', 'l'];

/** ColorIonic is a numeric enum; only the colours the editor offers are accepted. */
function colorValidations(fieldName: string, color: unknown): void {
  test(fieldName, 'notNumber', () => {
    enforce(color).isNumber();
  });
  test(fieldName, 'invalidEnum', () => {
    enforce(color).inside([...TIMELINE_COLORS]);
  });
}

/** Empty = not linked; otherwise an in-app path or an http(s) url — the same rule the reader links by. */
function linkValidations(fieldName: string, link: unknown): void {
  stringValidations(fieldName, link, TIMELINE_LINK_LENGTH);
  omitWhen(typeof link !== 'string' || link.trim().length === 0, () => {
    test(fieldName, '@cms/section/feature.validation.timelineLink', () => {
      enforce(timelineLinkKind(link as string)).notEquals('');
    });
  });
}

/**
 * Config fields are optional on sections saved before the editor existed, so the config is read
 * through `withTimelineDefaults`. The calendar source needs the calendar key in `name`.
 */
export const timelineSectionValidations = staticSuite((model: TimelineSection) => {
  baseSectionValidations(model);

  const config = withTimelineDefaults(model.properties);

  omitWhen(config.source !== 'calendar', () => {
    test('name', 'required', () => {
      enforce(model.name).isString().isNotBlank();
    });
  });

  stringsValidations('dateStyle.size', config.dateStyle.size, SIZES);
  colorValidations('dateStyle.color', config.dateStyle.color);
  stringsValidations('titleStyle.size', config.titleStyle.size, SIZES);
  colorValidations('titleStyle.color', config.titleStyle.color);
  colorValidations('axisColor', config.axisColor);

  // only the list of the chosen source is checked: the other one is emptied on save and never blocks it
  omitWhen(config.source !== 'entries', () => {
    config.entries.forEach((entry, i) => {
      const p = `entries.${i}`;
      test(`${p}.date`, 'invalidDate', () => {
        enforce(typeof entry.date === 'string' && classifyStoreDate(entry.date) === 'full').isTruthy();
      });
      stringValidations(`${p}.title`, entry.title, TIMELINE_TITLE_LENGTH);
      stringValidations(`${p}.subtitle`, entry.subtitle, TIMELINE_SUBTITLE_LENGTH);
      stringValidations(`${p}.text`, entry.text, TIMELINE_TEXT_LENGTH);
      stringValidations(`${p}.imageAlt`, entry.imageAlt, TIMELINE_TITLE_LENGTH);
      linkValidations(`${p}.link`, entry.link);
    });
  });

  omitWhen(config.source !== 'calendar', () => {
    config.eventOverrides.forEach((override, i) => {
      linkValidations(`eventOverrides.${i}.link`, override.link);
    });
  });
});
