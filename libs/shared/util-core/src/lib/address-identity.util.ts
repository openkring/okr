import type { AddressModel } from '@okr/shared-models';

import { parsePhoneNumberFromString } from './country.util';
import { normalizeEmail } from './email.util';

/**
 * A phone number's E.164 form (`+41791234567`), default country CH, so `079 123 45 67`,
 * `+41791234567` and `0041 79 123 45 67` share one key. Undefined for a value that is not a
 * number: a label ("Zentrale"), a fragment ("+41 44" — two equal fragments would merge two
 * people), or anything the parser rejects.
 */
export function phoneKey(value: string | undefined): string | undefined {
  if (!value || (value.match(/\d/g) ?? []).length < 7) return undefined;
  try {
    return parsePhoneNumberFromString(value, 'CH')?.number || undefined;
  } catch {
    return undefined;
  }
}

function webKey(url: string | undefined): string {
  return (url ?? '')
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
    .replace(/^www\./, '')
    .replace(/\/+$/, '');
}

function postalKey(a: Partial<AddressModel>): string {
  const street = (a.streetName ?? '')
    .toLowerCase()
    .replace(/strasse/g, 'str')
    .replace(/[\s.]/g, '');
  const parts = [street, (a.streetNumber ?? '').toLowerCase().replace(/\s/g, ''), (a.zipCode ?? '').trim(), (a.countryCode ?? '').trim().toLowerCase()];
  return street ? parts.join('|') : '';
}

/**
 * The identity of an address value: `<channel>|<key>` (spec 1.193 §5.1), or `undefined` when the
 * row carries no comparable value. Only the field the channel carries takes part.
 */
export function addressIdentity(address: Partial<AddressModel> | undefined): string | undefined {
  if (!address?.addressChannel) return undefined;
  const channel = address.addressChannel;
  let key: string | undefined;
  switch (channel) {
    case 'email':
      key = normalizeEmail(address.email).toLowerCase();
      break;
    case 'phone':
      key = phoneKey(address.phone);
      break;
    case 'bankaccount':
      key = (address.iban ?? '').replace(/\s/g, '').toUpperCase();
      break;
    case 'ssn':
      key = (address.ssn ?? '').replace(/\D/g, '');
      break;
    case 'dob':
      key = address.dob?.trim();
      break;
    case 'dod':
      key = address.dod?.trim();
      break;
    case 'postal':
      key = address.locationKey || postalKey(address);
      break;
    default:
      // web and the social channels (linkedin, twitter, xing, skype, facebook, instagram, twint)
      key = webKey(address.url);
  }
  return key ? `${channel}|${key}` : undefined;
}

/** The tenants that entered this value themselves: `collectedBy ∩ tenants`; legacy rows (no `collectedBy`) count as collected by all their tenants. */
export function collectedTenants(address: Pick<AddressModel, 'tenants'> & { collectedBy?: string[] }): string[] {
  const tenants = address.tenants ?? [];
  const collectedBy = address.collectedBy;
  return collectedBy ? tenants.filter((t) => collectedBy.includes(t)) : tenants;
}

/** The fields that carry an address's value, over all channels (`addressValueKey`; mirrored by `sharedValueKept` in firestore.rules). */
export const ADDRESS_VALUE_FIELDS = ['email', 'phone', 'url', 'iban', 'ssn', 'dob', 'dod', 'streetName', 'streetNumber', 'zipCode', 'city', 'countryCode'] as const;

/**
 * A strict comparison key over the raw value fields: `<channel>|<values>`, lower-cased and without
 * whitespace (spec 1.193). The fallback where `addressIdentity` has no answer — a city-only postal
 * row, a phone fragment, a cleared value — so two such rows are still told apart by what they carry.
 * Never empty: a row without any value gives `<channel>|`.
 */
export function addressValueKey(address: Partial<AddressModel> | undefined): string {
  const values = ADDRESS_VALUE_FIELDS.map((field) => String(address?.[field] ?? '').toLowerCase().replace(/\s+/g, ''));
  return `${address?.addressChannel ?? ''}|${values.join('|')}`;
}
