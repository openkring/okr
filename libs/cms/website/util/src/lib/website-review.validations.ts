import { enforce, omitWhen, staticSuite, test } from 'vest';

import { WEBSITE_REVIEW_I18N_KEYS as K } from './website-i18n';

/** Caps kept in step with the operator callables (apps/functions/src/website/website-admin.ts). */
export const WEBSITE_NAME_LENGTH = 200;
export const WEBSITE_TAGLINE_LENGTH = 500;
export const WEBSITE_SITE_ID_LENGTH = 40;
export const WEBSITE_DOMAIN_LENGTH = 200;

/** Exactly what `createWebsite` enforces (stricter than SAFE_SITE_ID): lowercase, digits, dashes, 1–40. */
const SITE_ID_PATTERN = /^[a-z0-9-]{1,40}$/;
const HOSTNAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** The «Add website» form (spec 1.223). */
export interface WebsiteAddFormModel {
  tenantId: string;
  siteId: string;
  name: string;
  domain: string;
  languages: string[];
}

/** The operator's edit of a website: only the fields `updateWebsiteOperator` accepts. */
export interface WebsiteReviewEditFormModel {
  name: string;
  languages: string[];
  tagline: string;
  taglineI18n: Record<string, string>;
}

/**
 * Whether `value` names a website host: with or without `http(s)://`, a hostname with a dot, no port or credentials.
 * A path is allowed and dropped by the server, which normalises the value to `https://<host>`.
 */
export function isWebsiteDomain(value: string): boolean {
  const input = (value ?? '').trim();
  if (!input || input.length > WEBSITE_DOMAIN_LENGTH) return false;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(input) ? input : `https://${input}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
    if (url.username || url.password || url.port) return false;
    return HOSTNAME.test(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function nameTests(name: string): void {
  const trimmed = (name ?? '').trim();
  test('name', K.validation_nameRequired, () => { enforce(trimmed.length).greaterThan(0); });
  test('name', K.validation_nameTooLong, () => { enforce(trimmed.length).lessThanOrEquals(WEBSITE_NAME_LENGTH); });
}

function languageTests(languages: string[]): void {
  test('languages', K.validation_languagesRequired, () => { enforce((languages ?? []).length).greaterThan(0); });
  omitWhen((languages ?? []).length === 0, () => {
    test('languages', K.validation_languagesDe, () => { enforce((languages ?? []).includes('de')).isTruthy(); });
  });
}

export const websiteAddValidations = staticSuite((model: WebsiteAddFormModel) => {
  test('tenantId', K.validation_tenantRequired, () => { enforce((model.tenantId ?? '').trim().length).greaterThan(0); });

  const siteId = model.siteId ?? '';
  test('siteId', K.validation_siteIdRequired, () => { enforce(siteId.length).greaterThan(0); });
  omitWhen(siteId.length === 0, () => {
    test('siteId', K.validation_siteIdPattern, () => { enforce(SITE_ID_PATTERN.test(siteId)).isTruthy(); });
  });

  nameTests(model.name);

  const domain = (model.domain ?? '').trim();
  omitWhen(domain.length === 0, () => {
    test('domain', K.validation_domainInvalid, () => { enforce(isWebsiteDomain(domain)).isTruthy(); });
  });

  languageTests(model.languages);
});

/** `originalLanguages` are the site's stored languages: the edit may add to them, never remove one. */
export const websiteReviewEditValidations = staticSuite((model: WebsiteReviewEditFormModel, originalLanguages: string[] = []) => {
  nameTests(model.name);
  languageTests(model.languages);
  test('languages', K.validation_languagesRemoved, () => {
    enforce(originalLanguages.every((l) => (model.languages ?? []).includes(l))).isTruthy();
  });

  test('tagline', K.validation_taglineTooLong, () => {
    enforce((model.tagline ?? '').trim().length).lessThanOrEquals(WEBSITE_TAGLINE_LENGTH);
  });
  // one test per offered language, filed as `taglineI18n.<lang>`, so the note shows under that language's field only;
  // a stored translation of a language the site no longer offers is kept and not shown, hence not validated
  for (const lang of (model.languages ?? []).filter((l) => l !== 'de')) {
    test(`taglineI18n.${lang}`, K.validation_taglineTooLong, () => {
      enforce((model.taglineI18n?.[lang] ?? '').trim().length).lessThanOrEquals(WEBSITE_TAGLINE_LENGTH);
    });
  }
});
