import { END_FUTURE_DATE_STR, LONG_NAME_LENGTH, NAME_LENGTH, SHORT_NAME_LENGTH, STORE_DATE_LENGTH, STORE_DATETIME_LENGTH, TIME_LENGTH, URL_LENGTH } from '@okr/shared-constants';
import { enforce, omitWhen, test } from 'vest';
import { checkDate, DateFormat, isValidPartialStoreDate } from './date.util';
import { isInAppOn, NotificationPrefs, storedChannels } from './notification-settings.util';
import { isArrayOfStrings, isAvatarInfo, isMoney } from './type.util';
import { isImageRef } from './image-ref.util';

import { AddressableModel, AvatarInfo, DeliveryChannel, OkrModel, isAddressableModel, isBaseModel, isNamedModel, isPersistedModel, isSearchableModel, isTaggedModel, MoneyModel, NamedModel, PersistedModel, SearchableModel, TaggedModel } from '@okr/shared-models';

/** @param nameLength the cap on `name` for a NamedModel; a suite whose form allows longer names passes its own */
export function baseValidations(model: OkrModel, givenTenants: string, givenTags: string, nameLength = LONG_NAME_LENGTH) {

  omitWhen(!isBaseModel(model), () => {
    // No length cap on `okey`: it is the document id, which no form shows or edits. Ids are random
    // (20 chars), content hashes (64) or readable import slugs (`sub_bkg_parallels-desktop-for-mac-pro-1-year`,
    // 44). A cap rejected such a record on every edit, and the modal never offered its save bar.
    stringValidations('okey', model.okey);
  });

  omitWhen(!isNamedModel(model), () => {
    const m = model as unknown as NamedModel;
    stringValidations('name', m.name, nameLength);
  });

  omitWhen(!isTaggedModel(model), () => {
    const m = model as unknown as TaggedModel;
    tagValidations('tags', m.tags, givenTags);
  });

  omitWhen(!isSearchableModel(model), () => {
    const m = model as unknown as SearchableModel;
    // No length cap on `index`: it is GENERATED (getCaleventIndex, getGroupIndex, ...) and every
    // service overwrites it at save time, AFTER this suite has run. Capping it could therefore only
    // reject a value the user cannot see, cannot edit, and that is about to be replaced anyway —
    // the form would simply never offer its save bar. It was inert while the cap rode on the
    // isMandatory flag; with caps enforced it would have blocked real records (one live scs
    // calevent's index is 113 characters against LONG_NAME_LENGTH = 100).
    stringValidations('index', m.index);
  });

  omitWhen(!isAddressableModel(model), () => {
    const m = model as unknown as AddressableModel;
    stringValidations('favZipCode', m.favZipCode, SHORT_NAME_LENGTH);
  });

  omitWhen(!isPersistedModel(model), () => {
    const m = model as unknown as PersistedModel;
    booleanValidations('isArchived', m.isArchived, false);
  });
};


export function avatarValidations(fieldName: string, avatar: unknown) {

  omitWhen(!avatar, () => {
    test(fieldName, 'avatarFormat', () => {
      enforce(isAvatarInfo(avatar)).isTruthy();
    });

    test(fieldName, 'avatarFormat', () => {
      const avatarInfo = avatar as AvatarInfo;
      stringValidations(`${fieldName}.key`, avatarInfo.key, NAME_LENGTH, 4, true);
      stringValidations(`${fieldName}.name1`, avatarInfo.name1, LONG_NAME_LENGTH);
      stringValidations(`${fieldName}.name2`, avatarInfo.name2, LONG_NAME_LENGTH);
      stringsValidations(`${fieldName}.modelType`, avatarInfo.modelType, ['person', 'org', 'resource', 'user', 'group', 'account']);
      stringValidations(`${fieldName}.type`, avatarInfo.type, LONG_NAME_LENGTH);
      stringValidations(`${fieldName}.subType`, avatarInfo.subType, LONG_NAME_LENGTH);
      stringValidations(`${fieldName}.label`, avatarInfo.label, LONG_NAME_LENGTH);
    });
  });
}

export function moneyValidations(fieldName: string, money: unknown) {
  omitWhen(!money, () => {
    test(fieldName, 'moneyFormat', () => {
      enforce(isMoney(money)).isTruthy();
    });

    test(fieldName, 'moneyFormat', () => {
      const moneyModel = money as MoneyModel;
      numberValidations(`${fieldName}.amount`, moneyModel.amount, true, 0);
      stringValidations(`${fieldName}.currency`, moneyModel.currency, 3, 3, true);
      stringsValidations(`${fieldName}.periodicity`, moneyModel.periodicity, ['once', 'daily', 'workdays', 'monthly', 'biweekly', 'monthly', 'quarterly', 'yearly']);
    });
  });
}

export function booleanValidations(fieldName: string, value: unknown, shouldBe?: boolean) {
  test(fieldName, 'notNull', () => {
    enforce(value).isNotNull();
  });
  test(fieldName, 'notUndefined', () => {
    enforce(value).isNotUndefined();
  });
  test(fieldName, 'notBoolean', () => {
    enforce(value).isBoolean();
  });
  omitWhen(shouldBe === undefined, () => {
    test(fieldName, 'invalidValue', () => {
      enforce(value).equals(shouldBe);
    });
  });
}

export function categoryValidations(fieldName: string, category: unknown, categoryEnum: object) {
  test(fieldName, 'notNull', () => {
    enforce(category).isNotNull();
  });
  test(fieldName, 'notUndefined', () => {
    enforce(category).isNotUndefined();
  });
  test(fieldName, 'notNumber', () => {
    enforce(category).isNumber();
  });
  test(fieldName, 'invalidEnum', () => {
    enforce(category).inside(Object.values(categoryEnum));
  });
}

/**
 * A list of delivery channels: at least one, all known, none twice.
 *
 * Not `categoryValidations`: that one enforces `isNumber()` on a scalar, and a channel is
 * a string in a list. Empty is invalid rather than blocked in the UI — the control must let
 * you clear the last tick to swap it for another one; the form reports the error instead.
 */
export function deliveryChannelsValidations(fieldName: string, value: unknown) {
  test(fieldName, 'notArray', () => {
    enforce(Array.isArray(value)).isTruthy();
  });
  test(fieldName, 'empty', () => {
    enforce(Array.isArray(value) && value.length > 0).isTruthy();
  });
  test(fieldName, 'invalidEnum', () => {
    const known = Object.values(DeliveryChannel) as string[];
    enforce(Array.isArray(value) && value.every((entry) => known.includes(entry as string))).isTruthy();
  });
  test(fieldName, 'duplicate', () => {
    enforce(Array.isArray(value) && new Set(value).size === value.length).isTruthy();
  });
}

/**
 * The notification settings per source. An empty list is a valid choice (off), except for `invoice`:
 * an invoice needs at least one way, and in-app alone gives a signal only while `chat` is in-app.
 * A missing source is no error, the reader then falls back to a valid value.
 */
export function notificationSettingsValidations(fieldName: string, settings: unknown): void {
  const isMap = typeof settings === 'object' && settings !== null && !Array.isArray(settings);
  const prefs: NotificationPrefs = { notifications: isMap ? settings : {} };
  // the stored value: `notificationChannels` would already repair what has to be reported here
  const invoice = storedChannels(prefs, 'invoice');
  const isInAppOnly = invoice?.length === 1 && invoice[0] === DeliveryChannel.Chat;

  test(fieldName, 'notificationSettingsMissing', () => {
    enforce(isMap).isTruthy();
  });
  test(fieldName, 'notificationInvoiceRequired', () => {
    enforce(invoice?.length === 0).isFalsy();
  });
  test(fieldName, 'notificationInvoiceNeedsChat', () => {
    enforce(isInAppOnly && !isInAppOn(prefs, 'chat')).isFalsy();
  });
}

export function stringsValidations(fieldName: string, value: unknown, validValues: string[]) {
  test(fieldName, 'notNull', () => {
    enforce(value).isNotNull();
  });
  test(fieldName, 'notUndefined', () => {
    enforce(value).isNotUndefined();
  });
  test(fieldName, '@shared/util-core.validation.notString', () => {
    enforce(value).isString();
  });
  test(fieldName, 'invalidValue', () => {
    enforce(value).inside(validValues);
  });
}

export function stringArrayValidations(fieldName: string, values: unknown, validValues: string[]) {
  test(fieldName, 'notNull', () => {
    enforce(values).isNotNull();
  });
  test(fieldName, 'notUndefined', () => {
    enforce(values).isNotUndefined();
  });
  test(fieldName, 'notArray', () => {
    enforce(Array.isArray(values)).isTruthy();
  });
  omitWhen(!Array.isArray(values), () => {
    (values as unknown[]).forEach(values => {
      test(fieldName, '@shared/util-core.validation.notString', () => {
        enforce(values).isString();
      });
    });
    (values as string[]).forEach((value, index) => {
      test(`${fieldName}[${index}]`, 'invalidValue', () => {
        enforce(value).inside(validValues);
      });
    });
  });
}

export function stringArrayContainsValidation(
  fieldName: string,
  values: unknown,
  requiredValues: string[],
  isMandatory = true
) {
  test(fieldName, 'notArray', () => {
    enforce(Array.isArray(values)).isTruthy();
  });

  omitWhen(!isMandatory, () => {
    test(fieldName, 'tenantsLength', () => {
      enforce((values as unknown[]).length).greaterThan(0);
    });
  });

  omitWhen(!Array.isArray(values), () => {
    (values as unknown[]).forEach(values => {
      test(fieldName, '@shared/util-core.validation.notString', () => {
        enforce(values).isString();
      });
    });
    test(fieldName, 'missingRequiredValue', () => {
      const hasRequired = requiredValues.some(required =>
        (values as string[]).includes(required)
      );
      enforce(hasRequired).isTruthy();
    });
  });
}

export function dateValidations(fieldName: string, date: unknown) {

  stringValidations(fieldName, date, STORE_DATE_LENGTH, STORE_DATE_LENGTH);

  // END_FUTURE_DATE_STR ('99991231') is the open-ended sentinel used by every validity
  // period (membership dateOfExit, esign validTo, …) — it is outside the 1850..2100 range
  // on purpose and must not be reported as an invalid date.
  omitWhen(date === '' || date === END_FUTURE_DATE_STR, () => {
    test(fieldName, 'invalidDate', () => {
      enforce(checkDate(fieldName, date as string, DateFormat.StoreDate, 1850, 2100, false)).isTruthy();
    });
  });
}

/**
 * Like dateValidations, but also accepts the two partial StoreDate forms:
 * '19850000' (year only) and '00000415' (birthday, year unknown).
 *
 * Use ONLY on the person dateOfBirth/dateOfDeath fields. Every other date field must
 * stay on dateValidations — a partial value elsewhere is a bug, not an input.
 */
export function partialDateValidations(fieldName: string, date: unknown) {

  stringValidations(fieldName, date, STORE_DATE_LENGTH, STORE_DATE_LENGTH);

  omitWhen(date === '', () => {
    test(fieldName, 'invalidDate', () => {
      enforce(isValidPartialStoreDate(date as string)).isTruthy();
    });
  });
}

export function timeValidations(fieldName: string, timeValue: unknown) {

  stringValidations(fieldName, timeValue, 5, TIME_LENGTH);

  omitWhen(timeValue === '', () => {
    test(fieldName, 'invalidTime', () => {
      enforce(checkTime(timeValue as string)).isTruthy();
    });
  });
}

export function extractMinutes(timeValue: string): number {
  const time = timeValue.split(':');
  const hours = parseInt(time[0], 10);
  const minutes = parseInt(time[1], 10);
  return hours * 60 + minutes;
}

export function checkTime(timeValue: string): boolean {
  const time = timeValue.split(':');
  if (time.length !== 2) {
    return false;
  }
  const hours = parseInt(time[0], 10);
  const minutes = parseInt(time[1], 10);
  if (isNaN(hours) || isNaN(minutes)) {
    return false;
  }
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) {
    return false;
  }
  return true;
}

export function dateTimeValidations(fieldName: string, date: unknown) {

  stringValidations(fieldName, date, STORE_DATETIME_LENGTH, STORE_DATETIME_LENGTH);

  omitWhen(date === '', () => {
    test(fieldName, 'invalidDateTime', () => {
      enforce(checkDate(fieldName, date as string, DateFormat.StoreDateTime, 1850, 2100, false)).isTruthy();
    });
  });
}

export function numberValidations(fieldName: string, value: unknown, isInteger = true, min = 0, max?: number) {
  test(fieldName, 'notNull', () => {
    enforce(value).isNotNull();
  });
  test(fieldName, 'notUndefined', () => {
    enforce(value).isNotUndefined();
  });
  test(fieldName, 'notNumber', () => {
    enforce(value).isNumber();
  });
  omitWhen(isInteger === false, () => {
    test(fieldName, 'notInteger', () => {
      enforce(Number.isInteger(Number(value))).isTruthy();
    });
  });
  test(fieldName, 'tooSmall', () => {
    enforce(value).greaterThanOrEquals(min);
  });
  omitWhen(max === undefined, () => {
    test(fieldName, 'tooLarge', () => {
      enforce(value).lessThanOrEquals(max);
    });
  });
}

export function stringValidations(fieldName: string, value: unknown, maxLength?: number, minLength = 0, isMandatory = false): void {
  test(fieldName, 'notNull', () => {
    enforce(value).isNotNull();
  });
  test(fieldName, 'notUndefined', () => {
    enforce(value).isNotUndefined();
  });
  test(fieldName, '@shared/util-core.validation.notString', () => {
    enforce(value).isString();
  });
  omitWhen(isMandatory === false, () => {
    test(fieldName, 'required', () => {
      enforce(value as string).isNotBlank();
    });
  });
  // A declared cap applies whether the field is mandatory or not — an optional field with a
  // maxLength used to be silently unchecked, because this test was gated on isMandatory as well.
  // Still skipped when there is no string to measure: `shorterThanOrEquals` on undefined/null
  // throws, which Vest records as a failure, and every empty optional field would report 'tooLong'.
  omitWhen(maxLength === undefined || typeof value !== 'string' || value.length === 0, () => {
    test(fieldName, 'tooLong', () => {
      enforce(value as string).shorterThanOrEquals(maxLength);
    });
  });
  omitWhen(minLength === undefined || isMandatory === false, () => {
    test(fieldName, 'tooShort', () => {
      enforce(value as string).longerThanOrEquals(minLength);
    });
  });
}

export function tenantValidations(tenants: unknown, givenTenants: string) {
  stringArrayContainsValidation('tenants', tenants, givenTenants.split(','));
  stringArrayValidations('tenants', tenants, givenTenants.split(','));
  test('tenants', 'tenantsType', () => {
    enforce(isArrayOfStrings(tenants)).isTruthy();
  });

  test('tenants', 'tenantsLength', () => {
    enforce((tenants as string[]).length).greaterThan(0);
  });

  const _tenants = tenants as string[];
  const _givenTenants = givenTenants.split(',');
  _tenants.forEach((tenant) => {
    test('tenants', 'tenantValid', () => {
      enforce(tenant).inside(_givenTenants);
    });
  });
}

/**
 * Whether the given fields are free of validation errors — the validity a form should report.
 *
 * The model-wide suites (personValidations, userValidations, …) also validate data the form
 * never renders: a person's `tags`, `index`, `notes`, `bexioId`. An error there makes
 * `result.isValid()` false, which disables the change-confirmation bar with NOTHING on screen
 * explaining why and no field to correct — that is how a legacy tag on a person document made
 * the whole profile page unsavable. A form's save state must reflect the fields that form edits;
 * data problems elsewhere belong in the AOC data-validation reports, which still run the full suite.
 *
 * @param result the suite result to inspect
 * @param fieldNames the fields the form actually renders and edits
 */
export function isValidForFields(result: { hasErrors: (fieldName?: string) => boolean }, fieldNames: string[]): boolean {
  return !fieldNames.some(fieldName => result.hasErrors(fieldName));
}

/**
 * Tags are only ever picked from chips, never typed, so checking them against the tenant's list
 * cannot catch a user's mistake. It could only lock a record whose tag was later removed from the
 * list: one unknown tag made the whole edit form invalid and unsaveable. So only the string and
 * its length are checked. `_givenTags` stays in the signature for the existing callers; drift
 * against the list is found by scripts/fix-tag-drift.mjs.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function tagValidations(fieldName: string, tags: unknown, _givenTags?: string) {
  stringValidations(fieldName, tags, LONG_NAME_LENGTH);
}

export function urlValidations(fieldName: string, url: unknown, maxLength = URL_LENGTH) {
  stringValidations(fieldName, url, maxLength);

  omitWhen(url === '', () => {
    test(fieldName, 'urlStart', () => {
      const _url = url as string;
      enforce(_url.startsWith('https://') || _url.startsWith('assets') || _url.startsWith('tenant') || _url.startsWith('/')).isTruthy();
    });
  });
}

/**
 * Validates a url that will be RENDERED as an image (imgix), not navigated to.
 * Stricter than urlValidations on purpose: `checkUrlType` only recognises https / assets/ / general/ /
 * tenant… as renderable, and classifies everything else — including a leading '/' — as 'key'.
 * urlValidations accepts a leading '/' because navigation targets need it; on an image field
 * that same value passes the form and then silently renders as an empty image (getImgixUrl
 * warns and returns ''). Note the required slash after 'assets': `checkUrlType` matches
 * 'assets/', so a bare 'assets…' is a 'key' too.
 * Image references (`avatar:person.<okey>`, `avatar:org.<okey>`, `icon:<name>`, spec 1.200) are
 * accepted too: renderers resolve them through IMAGE_REF_RESOLVER before building the imgix url.
 */
export function imageUrlValidations(fieldName: string, url: unknown) {
  stringValidations(fieldName, url, URL_LENGTH);

  omitWhen(url === '', () => {
    test(fieldName, 'imageUrlStart', () => {
      const _url = url as string;
      const renderable = _url.startsWith('https://') || _url.startsWith('assets/') || _url.startsWith('tenant');
      enforce(renderable || isImageRef(_url)).isTruthy();
    });
  });
}
