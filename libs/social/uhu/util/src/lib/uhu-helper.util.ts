import { UhuHelperModel, UhuLevel } from '@okr/shared-models';
import { UHU_LIMITS } from './uhu-request-state.util';

/** The UHU feature is on unless the tenant lists its enabled features and `uhu` is not among them. */
export function isUhuEnabled(enabledFeatures: string[] | undefined): boolean {
  return enabledFeatures === undefined || enabledFeatures.includes('uhu');
}

export function helperDocId(level: UhuLevel, personKey: string, tenantId: string): string {
  return level === '2ls' ? `${tenantId}.${personKey}` : personKey;
}

/** «Bruno K.»; without a last name just «Bruno». */
export function defaultDisplayName(firstName: string, lastName: string): string {
  const first = firstName.trim();
  const initial = lastName.trim().charAt(0).toUpperCase();
  return initial ? `${first} ${initial}.` : first;
}

export function normalizeHelper(h: Partial<UhuHelperModel>): UhuHelperModel {
  const defined = Object.fromEntries(Object.entries(h).filter(([, v]) => v !== undefined));
  const result = Object.assign(new UhuHelperModel(), defined);
  result.tenants = [...result.tenants];
  result.topicKeys = [...result.topicKeys];
  result.languages = [...result.languages];
  result.channels = [...result.channels];
  if (result.level === '2ls') delete result.compensation;
  return result;
}

/** Paused helpers are out; topic and language match first, then thanks, then name. Never by compensation. */
export function sortHelpers(helpers: UhuHelperModel[], topicKey: string, language: string): UhuHelperModel[] {
  const matches = (h: UhuHelperModel): boolean =>
    (!topicKey || h.topicKeys.includes(topicKey)) && (!language || h.languages.includes(language));
  return helpers
    .filter((h) => !h.isPaused)
    .sort((a, b) => Number(matches(b)) - Number(matches(a)) || b.thanksCount - a.thanksCount || a.displayName.localeCompare(b.displayName));
}

export function getRatingSummary(h: UhuHelperModel): { visible: boolean; average: number; count: number } {
  const count = h.ratingCount;
  return {
    visible: count >= UHU_LIMITS.ratingsVisibleFrom,
    average: count > 0 ? Math.round((h.ratingSum / count) * 10) / 10 : 0,
    count,
  };
}
