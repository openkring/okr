import { ListingModel, MarketplaceBoardModel, PersonModel, PricePeriod } from '@okr/shared-models';
import { addIndexElement, convertDateFormatToString, DateFormat, getFullName } from '@okr/shared-util-core';

import { MarketplaceI18n } from './marketplace-i18n';

/** Fills defaults and enforces the price rules of the offer kind (spec 1.183 §5). */
export function normalizeListing(listing: Partial<ListingModel>, board: MarketplaceBoardModel): ListingModel {
  const result = Object.assign(new ListingModel(board.tenants[0] ?? ''), listing);
  result.tenants = [...board.tenants];
  result.visibility = board.visibility;
  if (!result.boardKey) result.boardKey = board.okey;
  result.imageKeys = result.imageKeys ?? [];
  result.links = result.links ?? [];
  result.resourceKey = result.resourceKey ?? '';
  result.commentCount = result.commentCount ?? 0;

  if (result.direction === 'offer' && (result.offerKind === 'giveAway' || result.offerKind === 'lend')) {
    result.priceKind = 'free';
  }
  if (result.priceKind === 'free' || result.priceKind === 'onRequest') result.price = 0;
  if (!(result.direction === 'offer' && result.offerKind === 'rent')) result.pricePeriod = '';
  result.index = getListingIndex(result);
  return result;
}

/** «25», «25.50», «25,50», «1'200» → minor units; anything else → undefined. */
export function parsePriceInput(text: string): number | undefined {
  const cleaned = (text ?? '').trim().replace(/['’\s]/g, '');
  const m = /^(\d+)(?:[.,](\d{1,2}))?$/.exec(cleaned);
  if (!m) return undefined;
  return parseInt(m[1], 10) * 100 + parseInt((m[2] ?? '').padEnd(2, '0') || '0', 10);
}

function formatAmount(listing: ListingModel): string {
  const major = listing.price / 100;
  const text = Number.isInteger(major) ? String(major) : major.toFixed(2);
  return `${listing.currency} ${text}`;
}

const PERIOD_KEYS: Record<Exclude<PricePeriod, ''>, 'price_period_hour' | 'price_period_day' | 'price_period_week' | 'price_period_month'> = {
  hour: 'price_period_hour',
  day: 'price_period_day',
  week: 'price_period_week',
  month: 'price_period_month',
};

export function getPriceLabel(listing: ListingModel, i18n: MarketplaceI18n): string {
  switch (listing.priceKind) {
    case 'free':
      return i18n.price_free;
    case 'onRequest':
      return i18n.price_on_request;
    case 'negotiable':
      return `${formatAmount(listing)} · ${i18n.price_negotiable}`;
    default: {
      if (listing.pricePeriod) return `${formatAmount(listing)} / ${i18n[PERIOD_KEYS[listing.pricePeriod]]}`;
      return `${formatAmount(listing)} · ${i18n.price_fixed}`;
    }
  }
}

/** d.M.yyyy without leading zeros, built from the shared date formats. */
function viewDate(storeDate: string): string {
  return `${convertDateFormatToString(storeDate, DateFormat.StoreDate, DateFormat.DDMM)}.${convertDateFormatToString(storeDate, DateFormat.StoreDate, DateFormat.Year)}`;
}

export function getAvailabilityLabel(listing: ListingModel, i18n: MarketplaceI18n): string {
  const parts: string[] = [];
  if (listing.availableFrom) parts.push(`${i18n.availability_from} ${viewDate(listing.availableFrom)}`);
  if (listing.availableUntil) parts.push(`${i18n.availability_until} ${viewDate(listing.availableUntil)}`);
  return parts.length > 0 ? parts.join(' ') : i18n.availability_now;
}

export function canContact(listing: ListingModel, callerPersonKey: string): boolean {
  return listing.state === 'open' && listing.authorKey !== callerPersonKey;
}

/** Board owner `tenant.<id>` → tenant admin; `group.<okey>` → admin of that group. */
export function isBoardAdmin(board: MarketplaceBoardModel, isTenantAdmin: boolean, adminGroupKeys: string[]): boolean {
  if (board.owner.startsWith('group.')) return adminGroupKeys.includes(board.owner.slice('group.'.length));
  return isTenantAdmin;
}

export function getListingIndex(listing: ListingModel): string {
  let index = '';
  index = addIndexElement(index, 't', listing.title);
  index = addIndexElement(index, 'c', listing.categoryKey);
  index = addIndexElement(index, 'l', listing.locationText);
  return index;
}

/**
 * Display name of an inquiry's sender, read from the person record — never the client-written `senderName`, which
 * any sender could set to someone else's name. `fallback` («Gelöschtes Mitglied») when the person is gone.
 */
export function getSenderName(person: Pick<PersonModel, 'firstName' | 'lastName'> | undefined, fallback: string): string {
  const name = person ? getFullName(person.firstName, person.lastName).trim() : '';
  return name || fallback;
}
