import { DEFAULT_INDEX, DEFAULT_KEY, DEFAULT_NAME, DEFAULT_NOTES, DEFAULT_TAGS, DEFAULT_TENANTS } from '@okr/shared-constants';
import { BaseProperty, NamedModel, OkrModel, SearchableModel, TaggedModel } from './base.model';
import { RoleName } from './menu-item.model';
import { CurrencyCode } from './money.model';

/**
 * Marketplace (spec 1.183 §6): boards (one per tenant/group offering), listings and inquiries.
 */

export type ListingDirection = 'offer' | 'request';
export type OfferKind = 'sell' | 'lend' | 'rent' | 'giveAway';
export type PriceKind = 'free' | 'negotiable' | 'fixed' | 'onRequest';
export type Handover = 'pickup' | 'selfDismantle' | 'delivery' | 'shipping';
export type ContactMode = 'direct' | 'brokered';
export type MarketplaceVisibility = 'members' | 'public';
export type ListingState = 'draft' | 'submitted' | 'open' | 'reserved' | 'placed' | 'closed';
export type PricePeriod = '' | 'hour' | 'day' | 'week' | 'month';
export type InquiryChannel = 'dm' | 'email' | 'broker';
export type InquiryState = 'new' | 'forwarded' | 'answered' | 'closed';

export interface BoardFees {
  offerCommissionPercent: number; // on the final amount of a paid placement (BTVZ 10)
  requestFlatFee: number; // minor units, per free placement to a searcher (BTVZ 2000)
  currency: CurrencyCode; // 'CHF'
  exemptTag: string; // persons/orgs tagged with this pay nothing
}

export class MarketplaceBoardModel implements OkrModel, NamedModel, SearchableModel, TaggedModel {
  okey = DEFAULT_KEY;
  tenants: string[] = DEFAULT_TENANTS; // exactly one tenant
  isArchived = false;
  index = DEFAULT_INDEX;
  tags = DEFAULT_TAGS;
  name = DEFAULT_NAME; // «Skiff-Börse», «Fürenand», «Bauteilbörse»
  description = DEFAULT_NOTES; // shown above the list (rules, hints)
  owner = ''; // 'tenant.<id>' | 'group.<okey>'
  directions: ListingDirection[] = ['offer'];
  offerKinds: OfferKind[] = ['sell', 'giveAway'];
  handovers: Handover[] = ['pickup'];
  categoryListKey = ''; // FK -> category-lists; '' = no categories
  propertyFields: string[] = []; // extra text fields per listing, e.g. ['brand']
  visibility: MarketplaceVisibility = 'members';
  postingRole: RoleName = 'registered'; // minimum role to post
  contactMode: ContactMode = 'direct';
  allowEmailContact = true; // direct mode: e-mail relay offered besides the DM
  requiresApproval = false; // new listings wait for a board admin
  tracksPlacements = false; // «vermittelt» + placement record (BTVZ)
  maxDurationDays = 90; // 0 = unlimited; auto-close after n days open
  maxImages = 10;
  fees?: BoardFees; // phase C; absent = no fees

  constructor(tenantId: string) {
    this.tenants = [tenantId];
  }
}

export const MarketplaceBoardCollection = 'marketplace-boards';
export const MarketplaceBoardModelName = 'marketplaceBoard';

export class ListingModel implements OkrModel, SearchableModel, TaggedModel {
  okey = DEFAULT_KEY;
  tenants: string[] = DEFAULT_TENANTS;
  isArchived = false;
  index = DEFAULT_INDEX;
  tags = DEFAULT_TAGS;
  boardKey = ''; // FK -> marketplace-boards
  visibility: MarketplaceVisibility = 'members'; // copied from the board on write (rules need it, § 9)
  direction: ListingDirection = 'offer';
  offerKind: OfferKind = 'sell'; // ignored for requests
  title = '';
  description = '';
  categoryKey = ''; // CategoryItemModel name in the board's list
  resourceKey = ''; // FK -> resources: the item (spec §6.9); its own item has okey = this listing's okey
  priceKind: PriceKind = 'free';
  price = 0; // minor units; 0 for free / onRequest
  currency: CurrencyCode = 'CHF';
  pricePeriod: PricePeriod = ''; // rent only
  quantity = 1;
  locationText = ''; // «8708 Männedorf», «Bootshaus»
  zipCode = ''; // optional, for a later distance filter
  availableFrom = ''; // StoreDate; '' = immediately
  availableUntil = ''; // StoreDate; '' = open end
  handover: Handover = 'pickup';
  imageKeys: string[] = []; // DocumentModel okeys, images only, ordered
  links: string[] = []; // https URLs incl. YouTube/Vimeo
  state: ListingState = 'draft';
  authorKey = ''; // personKey
  authorName = ''; // display name at the time of writing
  createdAt = ''; // StoreDateTime
  openedAt = ''; // StoreDateTime of the last transition to open
  closedAt = ''; // StoreDateTime of placed / closed
  commentCount = 0; // maintained by a trigger, for the list card

  constructor(tenantId: string) {
    this.tenants = [tenantId];
  }
}

/** A phase A listing read before the D11 migration: it may still carry the old `properties` (spec §6.9). */
export type LegacyListing = ListingModel & { properties?: BaseProperty[] };

/** `ResourceModel.type` of a listing's own item (spec §6.9, D11). */
export const MarketplaceItemType = 'marketplace';

export function isMarketplaceItem(resource: { type?: string } | undefined): boolean {
  return resource?.type === MarketplaceItemType;
}
/** Resource lists leave out the marketplace items (D11): they are shown only on their listing. */
export function withoutMarketplaceItems<T extends { type?: string }>(resources: T[]): T[] {
  return resources.filter((r) => !isMarketplaceItem(r));
}

export const ListingCollection = 'marketplace-listings';
export const ListingModelName = 'listing';

/**
 * Sub-document `marketplace-listings/{okey}/private/placement`; only for boards with `tracksPlacements`.
 * Separate because it names the taker and must not be readable by everyone who can read the listing.
 */
export interface ListingPlacement {
  takerPersonKey: string; // '' when the taker is not a registered user
  takerName: string; // free text when takerPersonKey is ''
  takerLocality: string; // «Uster» — statistics
  placedAt: string; // StoreDate
  finalAmount: number; // minor units; 0 = free
  inquiryKey: string; // the inquiry that led to it, if any
  invoiceKeys: string[]; // FK -> invoices (phase C)
}

export const ListingPlacementPath = 'private/placement';

export class InquiryModel implements OkrModel {
  okey = DEFAULT_KEY;
  tenants: string[] = DEFAULT_TENANTS;
  isArchived = false;
  boardKey = '';
  listingKey = '';
  listingAuthorKey = ''; // copied, so rules and the poster's query need no join
  senderKey = ''; // personKey of the logged-in sender
  senderName = '';
  message = '';
  channel: InquiryChannel = 'email';
  state: InquiryState = 'new';
  createdAt = ''; // StoreDateTime
  forwardedAt = '';

  constructor(tenantId: string) {
    this.tenants = [tenantId];
  }
}

export const InquiryCollection = 'marketplace-inquiries';
export const InquiryModelName = 'inquiry';

/**
 * `marketplace-subscriptions` — a member's «neue Inserate» on one board (spec 1.183 phase B, owner decision B1):
 * one document per person and board; FCM only (B3).
 */
export class MarketplaceSubscriptionModel implements OkrModel {
  okey = DEFAULT_KEY;
  tenants: string[] = DEFAULT_TENANTS; // the board's tenant
  isArchived = false;
  personKey = ''; // FK -> persons; the subscriber
  boardKey = ''; // FK -> marketplace-boards
  directions: ListingDirection[] = ['offer']; // which kinds of new listings
  categoryKeys: string[] = []; // CategoryItemModel names; [] = all categories

  constructor(tenantId: string) {
    this.tenants = [tenantId];
  }
}

export const MarketplaceSubscriptionCollection = 'marketplace-subscriptions';
export const MarketplaceSubscriptionModelName = 'marketplaceSubscription';
