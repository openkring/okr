/**
 * The board list's context menu (`menuItems`, spec 1.183 §16). One DB menu for everybody: the board-admin entries
 * are left out by name in the list (`excludeNames`), because the board admin check (tenant admin or admin of the
 * owning group) is not a role the menu's `roleNeeded` could express. Each entry is a `call` row whose `url` is the
 * method named in the value below.
 */
export const MARKETPLACE_CONTEXT_MENU = 'c-marketplace';

/** menu item `name` per call; the call `url` is the key (`addListing`, `myListings`, `editSubscription`, `editBoard`, `reviewQueue`) */
export const MARKETPLACE_CONTEXT_ITEMS = {
  addListing: 'c-marketplace-add',
  myListings: 'c-marketplace-mine',
  editSubscription: 'c-marketplace-notify',
  editBoard: 'c-marketplace-board',
  reviewQueue: 'c-marketplace-review',
} as const;
