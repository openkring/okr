import { UhuHelperModel, UhuLevel } from '@okr/shared-models';
import { UHU_TENANT } from '@okr/shared-util-core';
import { UHU_LIMITS } from './uhu-request-state.util';

/** The `system` category list of the fixed UHU topics (seeded by scripts/db/seed-uhu-topics.mjs). */
export const UHU_TOPICS_CATEGORY = 'uhu-topics';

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

/**
 * A new profile of one level (spec 1.188 §5, §12). With a `template` (the person's profile of the other level) the
 * offer is copied — display name, intro, topics, languages, channels, availability — but never the admin flag
 * `isDefault2ls`, the moderation state, the counters, the timestamps or the UHU rules acceptance: the rules deny a
 * create that carries any of them, and the shared scope needs its own acceptance. A 1LS profile starts without
 * the club (opt-in `showClub`, see applyClubVisibility).
 */
export function newHelperProfile(level: UhuLevel, personKey: string, tenantId: string, displayName: string, template?: UhuHelperModel): UhuHelperModel {
  const p = new UhuHelperModel();
  if (template) {
    p.displayName = template.displayName;
    p.avatarKey = template.avatarKey ?? '';
    p.intro = template.intro ?? '';
    p.topicKeys = [...(template.topicKeys ?? [])];
    p.languages = [...(template.languages ?? p.languages)];
    p.channels = [...(template.channels ?? p.channels)];
    p.externalChannelLabel = template.externalChannelLabel ?? '';
    p.availability = template.availability ?? '';
  }
  if (!p.displayName) p.displayName = displayName;
  p.level = level;
  p.personKey = personKey;
  p.tenants = [level === '2ls' ? tenantId : UHU_TENANT];
  p.homeTenant = level === '2ls' ? tenantId : '';
  p.homeTenantName = '';
  p.showClub = false;
  return p;
}

/**
 * The club on a profile (final review item 2): a 1LS profile is readable by every UHU club, so it carries the
 * helper's club only with the opt-in `showClub` — otherwise both fields are ''. A 2LS profile is a plain document
 * of the club and keeps it. The rules enforce the 1LS half (uhuHelperClubOk).
 */
export function applyClubVisibility(helper: UhuHelperModel, tenantId: string, clubName: string): UhuHelperModel {
  if (helper.level === '1ls' && !helper.showClub) return { ...helper, homeTenant: '', homeTenantName: '' };
  return { ...helper, homeTenant: tenantId, homeTenantName: clubName || helper.homeTenantName };
}

/**
 * The tenants a published rating carries (final review item 1, §13): a 1LS rating is shared (`['uhu']`); a 2LS
 * rating talks about help inside one club and stays in that club. A 2LS rating without a club is refused rather
 * than published to everybody.
 */
export function uhuRatingScope(level: UhuLevel, tenantId: string): string[] {
  if (level !== '2ls') return [UHU_TENANT];
  if (!tenantId || tenantId === UHU_TENANT) throw new Error('A 2LS rating needs its club tenant.');
  return [tenantId];
}
