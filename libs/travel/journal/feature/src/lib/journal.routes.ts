import { Route } from '@angular/router';
import { isAuthenticatedGuard } from '@okr/auth-feature';

/**
 * The travel journal's routes (spec 1.113). They are mounted in the app's route table BEFORE the
 * isAppReadyGuard parent and outside the feature catalogue: that guard and the feature gate need
 * app-config, which an offline cold start does not have (spike S3). Only the Firebase sign-in is
 * required, and it is restored offline.
 */
/** The pages under /journal; the feature catalogue lazy-loads these (loadChildren), the app mounts JOURNAL_ROUTES. */
export const JOURNAL_CHILD_ROUTES: Route[] = [
  { path: '', loadComponent: () => import('./journal-list.page').then((m) => m.JournalListPage) },
  { path: ':journalKey', loadComponent: () => import('./journal-overview.page').then((m) => m.JournalOverviewPage) },
  // the book (desktop browser, authors only) — before ':journalKey/:footprintKey', which would take 'book' as a footprint key
  { path: ':journalKey/book', loadComponent: () => import('./journal-book.page').then((m) => m.JournalBookPage) },
  // the guests' visits (authors only: the callable refuses everybody else) — before ':footprintKey' for the same reason
  { path: ':journalKey/access', loadComponent: () => import('./journal-access.page').then((m) => m.JournalAccessPage) },
  { path: ':journalKey/:footprintKey', loadComponent: () => import('./journal-story.page').then((m) => m.JournalStoryPage) },
];

/** The guest page, as children of `g/:journalKey/:code` (the empty path inherits both params), for an app that lazy-loads it. */
export const JOURNAL_GUEST_CHILD_ROUTES: Route[] = [
  // a guest has no account: no app menu, the page brings its own site header
  { path: '', data: { showMenu: false }, loadComponent: () => import('./journal-guest.page').then((m) => m.JournalGuestPage) },
];

export const JOURNAL_ROUTES: Route[] = [
  { path: 'journal', canActivate: [isAuthenticatedGuard], children: JOURNAL_CHILD_ROUTES },
  // the guest's personal link (plan 7): no sign-in — the link code is the credential of the journalGuest callable
  { path: 'g/:journalKey/:code', data: { showMenu: false }, loadComponent: () => import('./journal-guest.page').then((m) => m.JournalGuestPage) },
];
