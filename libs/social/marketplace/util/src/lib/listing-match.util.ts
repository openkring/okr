import { ListingModel, MarketplaceSubscriptionModel } from '@okr/shared-models';

/**
 * Who hears about a new listing (spec 1.183 §13, phase B): authors of matching open requests and the board's
 * subscribers. Pure, so the trigger only reads and pushes.
 */

/** A listing that opens for the first time — publish or approve; a reopen (closed / reserved → open) is not new. */
export function isNewlyOpened(before?: Partial<ListingModel>, after?: Partial<ListingModel>): boolean {
  if (!after || after.isArchived || after.state !== 'open') return false;
  return !before || before.state === 'draft' || before.state === 'submitted';
}

/** Same category, or either side has none (owner decision B2: a board without categories matches everything). */
export function requestMatchesOffer(request: Pick<ListingModel, 'categoryKey'>, offer: Pick<ListingModel, 'categoryKey'>): boolean {
  const r = request.categoryKey ?? '';
  const o = offer.categoryKey ?? '';
  return r === '' || o === '' || r === o;
}

/** Direction and category of the subscription; [] = all categories, so an uncategorised listing reaches only those. */
export function subscriptionMatches(
  sub: Pick<MarketplaceSubscriptionModel, 'isArchived' | 'directions' | 'categoryKeys'>,
  listing: Pick<ListingModel, 'direction' | 'categoryKey'>,
): boolean {
  if (sub.isArchived) return false;
  // Firestore reads skip model defaults: a legacy document may lack the arrays
  if (!(sub.directions ?? ['offer']).includes(listing.direction ?? 'offer')) return false;
  const categories = sub.categoryKeys ?? [];
  return categories.length === 0 || categories.includes(listing.categoryKey ?? '');
}

/** Deduplicated recipients without the author; a person with a matching request gets the match notice only. */
export function newListingRecipients(authorKey: string, matchKeys: string[], subscriberKeys: string[]): { match: string[]; subscribers: string[] } {
  const match = [...new Set(matchKeys)].filter((key) => !!key && key !== authorKey);
  const subscribers = [...new Set(subscriberKeys)].filter((key) => !!key && key !== authorKey && !match.includes(key));
  return { match, subscribers };
}
