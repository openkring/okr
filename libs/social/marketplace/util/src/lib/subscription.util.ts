import { ListingDirection, MarketplaceSubscriptionModel } from '@okr/shared-models';

import { SubscriptionFormModel } from './subscription.validations';

/** The fixed document id of a member's subscription on a board: one per board and person (rules enforce it). */
export function subscriptionKey(boardKey: string, personKey: string): string {
  return `${boardKey}_${personKey}`;
}

/**
 * The form state for «Neue Inserate melden». A stored choice keeps only the directions and categories the board still
 * has; when no direction is left it falls back to the board's, so the form never shows an active, empty subscription.
 */
export function subscriptionFormOf(
  existing: Pick<MarketplaceSubscriptionModel, 'directions' | 'categoryKeys'> | undefined,
  boardDirections: ListingDirection[],
  boardCategoryKeys: string[],
): SubscriptionFormModel {
  if (!existing) return { active: false, directions: [...boardDirections], categoryKeys: [] };
  const kept = (existing.directions ?? []).filter((d) => boardDirections.includes(d));
  return {
    active: true,
    directions: kept.length > 0 ? kept : [...boardDirections],
    categoryKeys: (existing.categoryKeys ?? []).filter((k) => boardCategoryKeys.includes(k)),
  };
}
