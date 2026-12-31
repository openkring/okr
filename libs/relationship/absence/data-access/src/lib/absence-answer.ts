import { concat, map, Observable, of, OperatorFunction, switchMap, timer } from 'rxjs';

/** What `FirestoreService.searchDataWithMeta` emits. */
type Answer<T> = { items: T[]; fromCache: boolean; failed: boolean };

/** `loading`: the server has still to confirm that there is nothing; `failed`: it did not, or the query failed */
export type CheckedAnswer<T> = { items: T[]; state: 'loading' | 'loaded' | 'failed' };

/** How long an empty cache waits for the server before it counts as failed. */
const SERVER_WAIT_MS = 10_000;

/**
 * Tells «there is nothing» from «it could not be loaded». Nothing found in the cache alone proves nothing, e.g. after an
 * offline cold start: it waits for the server, offline not at all. A later answer of the server still counts.
 */
export function checkAnswer<T>(): OperatorFunction<Answer<T>, CheckedAnswer<T>> {
  return switchMap(({ items, fromCache, failed }): Observable<CheckedAnswer<T>> => {
    if (failed) return of({ items, state: 'failed' });
    if (items.length > 0 || !fromCache) return of({ items, state: 'loaded' });
    if (navigator.onLine === false) return of({ items, state: 'failed' });
    return concat(
      of<CheckedAnswer<T>>({ items, state: 'loading' }),
      timer(SERVER_WAIT_MS).pipe(map((): CheckedAnswer<T> => ({ items, state: 'failed' }))),
    );
  });
}
