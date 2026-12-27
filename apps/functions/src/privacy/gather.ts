import { Timestamp } from 'firebase-admin/firestore';
import { convertDateFormatToString, DateFormat } from '@okr/shared-util-core';
import { resolveArrayItemDocs, resolveDocs, SUBJECT_DATA_MAP } from './subject-data-map';
import type { SubjectCtx, SubjectDataEntry } from './types';

/**
 * D-P5-3 export — assembles the "gather" step of a GDPR/revDSG data export: given the
 * subject's ctx, walk `SUBJECT_DATA_MAP` and collect everything about them into one
 * bundle. A later task turns this bundle into a downloadable ZIP.
 *
 * Two shapes per row, driven by `SubjectDataEntry.onExport` (see types.ts):
 * - `'full'`  the row's documents go verbatim into `bundle.full[collection]`, or reduced by the
 *             row's `projectExport`.
 * - `'index'` the row's documents are reduced to `{ title, date, route }` only — this
 *             is what keeps a member's authored content (docs, calevents, tasks,
 *             comments, …) a list of links rather than a wholesale dump. Any field not
 *             named in `indexFields` MUST NOT reach the bundle.
 * - `'none'`  the row is skipped entirely; its fetcher is never even invoked.
 *
 * Independent of `onExport`, a row whose `anonymizeArrayItems` declares `exportAs` adds the
 * documents where the subject is only an element (another member's file transfer naming them as
 * a recipient), each reduced by `exportAs.project`, under `bundle.full[exportAs.section]`.
 */

/** One entry in an `index`-mode export section. Only these three fields ever appear. */
export interface IndexRow {
  readonly title: string;
  readonly date: string;
  readonly route: string;
}

export interface SubjectDataBundle {
  readonly generatedAt: string;
  readonly tenantId: string;
  readonly full: Record<string, unknown[]>;
  readonly index: Record<string, IndexRow[]>;
}

/**
 * Fetches one row's documents for a given subject. Injectable so `buildBundle` can be
 * unit-tested without a Firestore emulator; the production implementation is
 * `firestoreFetcher`, which is the only one allowed to call `resolveDocs`.
 */
export type Fetcher = (entry: SubjectDataEntry, ctx: SubjectCtx) => Promise<Record<string, unknown>[]>;

/** Joins an `indexFields.route` prefix with a document id, tolerating either convention
 * (`'/document/'` or `'/document'`) without ever producing a doubled or missing slash. */
function withRoute(routePrefix: string, okey: string): string {
  return routePrefix.endsWith('/') ? `${routePrefix}${okey}` : `${routePrefix}/${okey}`;
}

/**
 * Normalizes an index row's `date` field to a StoreDate (`yyyyMMdd`) string, the shape
 * every other index row's date field already is: `tasks.dueDate`,
 * `comments.creationDateTime`, `docs.dateOfDocCreation`, `calevents/trips/reservations
 * .startDate` are all `DEFAULT_DATE`/`DEFAULT_DATETIME`-typed strings.
 *
 * `esignList.createdAt` (see `esign.model.ts`) is the one exception in the map: it is a
 * genuine Firestore `Timestamp`, not a StoreDate string. `String(timestamp)` has no
 * `toString` override to hit and falls through to `Object.prototype.toString`, silently
 * producing the literal `"[object Object]"` in a legally-mandated export. This detects
 * that shape and routes it through the repo's mandatory date-conversion helpers
 * (`convertDateFormatToString` / `DateFormat`, never a custom formatter) instead.
 */
function toIndexDateString(value: unknown): string {
  if (value instanceof Timestamp) {
    // yyyy-MM-ddTHH:mm:ss — Timestamp#toDate().toISOString() emits milliseconds + 'Z',
    // which DateFormat.IsoDateTime does not expect; trim to the 19 chars it matches.
    const isoDateTime = value.toDate().toISOString().slice(0, 19);
    return convertDateFormatToString(isoDateTime, DateFormat.IsoDateTime, DateFormat.StoreDate, false);
  }
  return String(value ?? '');
}

/**
 * Pure assembly of a `SubjectDataBundle` from a set of map rows and an injected
 * `fetch`. Never touches Firestore itself — that is `fetch`'s job — so it is exercised
 * directly by `gather.spec.ts` with a fake fetcher and no emulator.
 */
export async function buildBundle(
  ctx: SubjectCtx,
  entries: readonly SubjectDataEntry[],
  fetch: Fetcher,
  fetchArrayItems: Fetcher = async () => [],
): Promise<SubjectDataBundle> {
  const bundle: SubjectDataBundle = {
    generatedAt: new Date().toISOString(),
    tenantId: ctx.tenantId,
    full: {},
    index: {},
  };

  for (const entry of entries) {
    const asElement = entry.anonymizeArrayItems?.exportAs;
    if (asElement) {
      // someone else's documents: only the projection leaves, never the raw document
      const docs = await fetchArrayItems(entry, ctx);
      bundle.full[asElement.section] = docs.map((d) => asElement.project(d, ctx));
    }

    if (entry.onExport === 'none') continue;

    const docs = await fetch(entry, ctx);

    if (entry.onExport === 'full') {
      const { projectExport } = entry;
      bundle.full[entry.collection] = projectExport ? docs.map((d) => projectExport(d, ctx)) : docs;
      continue;
    }

    // onExport === 'index' — reduce to title/date/route ONLY. Building the row via an
    // object literal that names exactly these three keys (rather than e.g. spreading
    // the source doc and deleting fields) is what makes a regression that adds a
    // fourth field to the row impossible to introduce silently.
    const fields = entry.indexFields;
    if (!fields) continue; // malformed row (should never happen; map's own tests guard this)
    bundle.index[entry.collection] = docs.map(
      (d): IndexRow => ({
        title: String(d[fields.title] ?? ''),
        date: toIndexDateString(d[fields.date]),
        route: withRoute(fields.route, String(d['okey'] ?? '')),
      }),
    );
  }

  return bundle;
}

/**
 * Production fetcher — runs the entry's Firestore query under the Admin SDK.
 *
 * MUST go through `resolveDocs`, never `entry.find(ctx).get()` directly: eight rows in
 * `SUBJECT_DATA_MAP` carry a `matches` predicate because Firestore cannot query the
 * shape they store, and `resolveDocs` is the only path that applies tenant scoping and
 * `matches` in the pinned order. Calling `find` directly compiles fine and would leak
 * other members' documents into this export.
 */
export const firestoreFetcher: Fetcher = async (entry, ctx) => {
  const docs = await resolveDocs(entry, ctx);
  return docs.map((d) => ({ okey: d.id, ...d.data() }));
};

/** Production fetcher for `anonymizeArrayItems.exportAs` — tenant-scoped via `resolveArrayItemDocs`. */
export const firestoreArrayItemFetcher: Fetcher = async (entry, ctx) => {
  const docs = await resolveArrayItemDocs(entry, ctx);
  return docs.map((d) => ({ okey: d.id, ...d.data() }));
};

/** Production entry point: gathers the full export bundle for one subject. */
export function gatherSubjectData(ctx: SubjectCtx): Promise<SubjectDataBundle> {
  return buildBundle(ctx, SUBJECT_DATA_MAP, firestoreFetcher, firestoreArrayItemFetcher);
}
