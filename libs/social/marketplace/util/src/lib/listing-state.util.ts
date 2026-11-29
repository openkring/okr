import { ListingModel, MarketplaceBoardModel } from '@okr/shared-models';

export type MarketplaceActor = 'author' | 'boardAdmin' | 'member';

/** Declaration order is the order in which actions are offered. */
export const LISTING_ACTIONS = ['publish', 'submit', 'approve', 'reject', 'reserve', 'unreserve', 'close', 'reopen', 'edit', 'remove'] as const;
export type ListingAction = (typeof LISTING_ACTIONS)[number];

/**
 * Which actions the caller may take on a listing (spec 1.183 §7, phase A: no `placed` state).
 * A board admin gets the author's actions plus approve/reject on `submitted`.
 */
export function getListingActions(listing: ListingModel, board: MarketplaceBoardModel, actors: MarketplaceActor[]): ListingAction[] {
  if (!actors.includes('author') && !actors.includes('boardAdmin')) return [];
  const result = new Set<ListingAction>();
  switch (listing.state) {
    case 'draft':
      result.add(board.requiresApproval ? 'submit' : 'publish').add('edit').add('remove');
      break;
    case 'submitted':
      if (actors.includes('boardAdmin')) result.add('approve').add('reject');
      result.add('remove');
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
