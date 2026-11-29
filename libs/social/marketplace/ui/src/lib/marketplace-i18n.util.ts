import { Signal } from '@angular/core';

import { MarketplaceI18n } from '@okr/social-marketplace-util';

/** The store-driven i18n arrives as signals; the marketplace util helpers (price/availability labels) want plain strings. */
export function resolveMarketplaceI18n(signals: Record<string, Signal<string>>): MarketplaceI18n {
  const result: Record<string, string> = {};
  for (const key of Object.keys(signals)) result[key] = signals[key]();
  return result as MarketplaceI18n;
}
