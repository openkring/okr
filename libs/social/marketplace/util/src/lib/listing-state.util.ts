import { ListingModel, MarketplaceBoardModel } from '@okr/shared-models';

export type MarketplaceActor = 'author' | 'boardAdmin' | 'member';

/** Declaration order is the order in which actions are offered. */
export const LISTING_ACTIONS = ['publish', 'submit', 'approve', 'reject', 'reserve', 'unreserve', 'close', 'reopen', 'edit', 'remove'] as const;
export type ListingAction = (typeof LISTING_ACTIONS)[number];

/**
 * Which actions the caller may take on a listing (spec 1.183 §7, phase A: no `placed` state).
 * Built per actor, then unioned in LISTING_ACTIONS order. Publish, submit, reserve and unreserve are author-only.
 */
export function getListingActions(listing: ListingModel, board: MarketplaceBoardModel, actors: MarketplaceActor[]): ListingAction[] {
  const result = new Set<ListingAction>();
  if (actors.includes('author')) {
    switch (listing.state) {
      case 'draft':
        result.add(board.requiresApproval ? 'submit' : 'publish').add('edit').add('remove');
        break;
      case 'submitted':
        result.add('remove'); // no edit while waiting for approval
        break;
      case 'open':
        result.add('reserve').add('close').add('edit').add('remove');
        break;
      case 'reserved':
        result.add('unreserve').add('close').add('edit').add('remove');
        break;
      case 'closed':
        result.add('reopen').add('remove');
        break;
      default:
        break; // 'placed' does not exist in phase A
    }
  }
  if (actors.includes('boardAdmin') && listing.state !== 'placed') {
    if (listing.state === 'submitted') result.add('approve').add('reject');
    if (listing.state === 'open' || listing.state === 'reserved') result.add('close');
    if (listing.state === 'closed') result.add('reopen');
    result.add('edit').add('remove');
  }
  return LISTING_ACTIONS.filter(a => result.has(a));
}

/** Returns a copy of the listing in its new state; `now` is a StoreDateTime. */
export function applyListingAction(listing: ListingModel, action: ListingAction, now: string): ListingModel {
  const copy: ListingModel = { ...listing };
  switch (action) {
    case 'publish':
    case 'approve':
      copy.state = 'open';
      copy.openedAt = now;
      break;
    case 'submit':
      copy.state = 'submitted';
      break;
    case 'reject':
      copy.state = 'draft';
      break;
    case 'reserve':
      copy.state = 'reserved';
      break;
    case 'unreserve':
      copy.state = 'open';
      break;
    case 'close':
      copy.state = 'closed';
      copy.closedAt = now;
      break;
    case 'reopen':
      copy.state = 'open';
      copy.openedAt = now;
      copy.closedAt = '';
      break;
    default:
      break; // edit / remove do not change the state
  }
  return copy;
}
