import { enforce, omitWhen, staticSuite, test } from 'vest';

import { NAME_LENGTH } from '@okr/shared-constants';
import { stringValidations } from '@okr/shared-util-core';

/**
 * What the «Externen Kalender abonnieren» modal collects (spec 1.240 §3.2) — exactly the input of the
 * `subscribeExternalCalendar` callable. `owner` is `'tenant'` or `'group.<groupKey>'`.
 */
export interface ExternalCalendarSubscribeData {
  url: string;
  name: string;
  owner: string;
  isPublic: boolean;
}

/** The name becomes the calendar's name and title; the callable rejects anything longer. */
export const CALENDAR_NAME_MAX = NAME_LENGTH;
/** Same cap as the callable (`MAX_URL_LENGTH` in external-feed.logic.ts). */
export const EXTERNAL_CALENDAR_URL_MAX = 2048;
/** Scoped key of the scheme error, shown by okr-error-note under the address field. */
export const EXTERNAL_URL_SCHEME_ERROR = '@calendar/calevent/feature.external.validation.urlScheme';

/**
 * The visibility a subscription starts with (spec 1.240 §3.2): a tenant calendar is for the whole tenant, a group
 * calendar for the group only until the user opens it up.
 */
export function defaultIsPublic(owner: string): boolean {
  return owner === 'tenant';
}

/**
 * Client pre-check of the feed address: `https://` or `webcal://` (the server's `normalizeFeedUrl` turns
 * webcal into https and does the real checks — host, private addresses, size).
 */
export function isFeedUrlScheme(url: string): boolean {
  return /^(https|webcal):\/\/\S+$/i.test(url.trim());
}

export const externalCalendarSuite = staticSuite((model: ExternalCalendarSubscribeData) => {
  stringValidations('url', model.url, EXTERNAL_CALENDAR_URL_MAX, 1, true);
  omitWhen(!model.url, () => {
    test('url', EXTERNAL_URL_SCHEME_ERROR, () => {
      enforce(isFeedUrlScheme(model.url)).isTruthy();
    });
  });
  stringValidations('name', model.name, CALENDAR_NAME_MAX, 1, true);
  // a selector value: mandatory, never capped
  stringValidations('owner', model.owner, undefined, 0, true);
});
