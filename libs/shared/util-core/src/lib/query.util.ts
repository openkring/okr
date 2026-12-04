import { DbQuery } from "@okr/shared-models";

/**
 * The shared-data sentinel. A document carrying `'system'` in its `tenants[]` is READABLE by
 * every tenant — the inversion of the normal default, where a shared document has to name each
 * tenant explicitly and a newly provisioned tenant therefore starts out seeing nothing.
 *
 * This is not new: `firestore.rules` has granted it since the rules were written
 * (`belongsToTenant()` → `data.tenants.hasAny(['system'])`, and the header comment at the top
 * of that file documents it), and `QueryValueType` in `db-query.model.ts` was typed
 * `string[]` specifically to allow `tenants array-contains-any ['scs', 'system']`. Only the
 * client-side QUERY half was ever missing, which is why no document in the database used the
 * sentinel until 2026-08-25: rules would have allowed the read, but `getSystemQuery` never
 * asked for it, so such a document was invisible to every list view.
 *
 * WRITES ARE DELIBERATELY NOT SHARED. `'system'` grants read only; a tenant client may never
 * create, update, archive or detach a `'system'` document (see `getDeletePatch` below and the
 * `canWriteTenant()` split in `firestore.rules`). Shared reference data is curated centrally
 * through the Admin SDK, because the alternative — letting any signed-in user of any tenant
 * rewrite a document every other tenant reads — is a cross-tenant write hole.
 *
 * ONLY for genuinely universal, non-personal reference data. NEVER for `persons`, `addresses`,
 * `users`, or anything else carrying content or PII: the sentinel makes a document readable
 * fleet-wide, which for those collections is precisely the thing tenant isolation exists to
 * prevent.
 */
export const SYSTEM_TENANT = 'system';

/**
 * Marker tenant of the cross-club «Users help users» scope (spec 1.188 §5). First-level helpers, requests,
 * ratings and library entries carry `tenants: ['uhu']`; no real tenant has this id.
 */
export const UHU_TENANT = 'uhu';

/** Localpart of the Matrix service account (`@bk2-bot:<server>`) that alone writes a UHU room's marker. */
export const MATRIX_BOT_LOCALPART = 'bk2-bot';

/** The bot's Matrix id on `serverName` ('' without a server name, which trusts no `uhu` marker). App side only:
 *  Cloud Functions take the id from the admin token's whoami (`fetchBotUserId`). */
export function matrixBotUserId(serverName: string): string {
  return serverName ? `@${MATRIX_BOT_LOCALPART}:${serverName}` : '';
}

/**
 * A room's `org.okr.tenant` marker with `uhu` honoured only when our bot wrote it (spec 1.188, ruling R12).
 * A `uhu` marker shows a room in every app of its members and lets all their pushers through, so a person
 * who sets it on a room they created must not get that: their `uhu` is dropped, which leaves the rest of the
 * marker (often `[]` = hidden everywhere). Every other marker is returned unchanged.
 * `botUserId` is the bot's full Matrix id; an empty or missing one trusts no `uhu` marker (fail closed).
 */
export function trustUhuMarker(tenants: string[], sender: string | undefined, botUserId: string | undefined): string[] {
  if (!tenants.includes(UHU_TENANT) || (!!botUserId && sender === botUserId)) return tenants;
  return tenants.filter((t) => t !== UHU_TENANT);
}

export function getRangeQuery(key: string, lowValue: number | string, highValue: number | string, isArchived = false): DbQuery[] {
  return [
    { key: 'isArchived', operator: '==', value: isArchived },
    { key: key, operator: '>=', value: lowValue },
    { key: key, operator: '<=', value: highValue }
  ]
}

/**
 * The standard tenant scope for a list query: not archived, and belonging to this tenant OR
 * shared fleet-wide via {@link SYSTEM_TENANT}.
 *
 * `array-contains-any` (not `array-contains`) is what makes the sentinel visible. Three notes:
 *  - No new Firestore indexes are needed. An `arrayConfig: CONTAINS` composite index serves
 *    `array-contains` and `array-contains-any` alike, so every index already in
 *    `firestore.indexes.json` keeps working unchanged.
 *  - Firestore still allows only ONE array clause per query, exactly as before. Call sites that
 *    wanted a second `array-contains` (folder `parents`, meeting `relatedKey`, rag sections)
 *    already work around that and are unaffected.
 *  - `getQuery` passes `operator` straight through to `where()`, so no query-builder change.
 */
export function getSystemQuery(tenant: string): DbQuery[] {
  return [
    { key: 'isArchived', operator: '==', value: false },
    { key: 'tenants', operator: 'array-contains-any', value: [tenant, SYSTEM_TENANT] }
  ]
}

/**
 * The same tenant scope as {@link getSystemQuery}, but WITHOUT the `isArchived == false` clause —
 * archived documents are included.
 *
 * Only for an admin-facing 'show archived' view. Archiving is this app's delete, so archived
 * documents are debris by definition: a series somebody gave up on, a group that was replaced.
 * That debris is invisible everywhere else, which is exactly how three parallel '4X-Dienstag'
 * series survived unnoticed for three months. Never use this for an ordinary list.
 */
export function getArchiveInclusiveQuery(tenant: string): DbQuery[] {
  return [
    { key: 'tenants', operator: 'array-contains-any', value: [tenant, SYSTEM_TENANT] }
  ]
}

/**
 * Adds system queries to the existing query array for a specific tenant.
 * @param dbQuery The existing database query array. Beware: it will be modified.
 * @param tenant The tenant identifier.
 * @returns The updated database query array with system queries added.
 */
export function addSystemQueries(dbQuery: DbQuery[], tenant: string): DbQuery[] {
  for (const query of getSystemQuery(tenant)) {
    dbQuery.push(query);
  }
  return dbQuery;
}

/**
 * Whether a document read **by document id** belongs to the given tenant.
 *
 * Queries are tenant-scoped by `getSystemQuery` (`tenants array-contains`), but a read by
 * id bypasses that filter entirely — and `pages`/`sections` are world-readable in
 * `firestore.rules` (the anonymous PWA landing needs them), so nothing else stops a
 * cross-tenant read. Any code path that resolves a document from a key must call this.
 *
 * Deliberately checks ONLY `tenants`: whether archived documents are wanted is a separate,
 * per-call-site decision (the AOC editors show them, the rendered page does not).
 *
 * @param doc the document (or undefined, e.g. a missing doc)
 * @param tenantId the tenant the reader belongs to
 */
export function belongsToTenant(
  doc: { tenants?: string[] } | undefined | null,
  tenantId: string
): boolean {
  return !!doc && Array.isArray(doc.tenants)
    && (doc.tenants.includes(tenantId) || doc.tenants.includes(SYSTEM_TENANT));
}

/**
 * Whether this tenant may WRITE the document — deliberately narrower than
 * {@link belongsToTenant}, which also accepts {@link SYSTEM_TENANT}.
 *
 * Read-sharing and write-sharing must not use one predicate. A `'system'` document is read by
 * every tenant, so allowing a tenant client to write it would let any signed-in user of any
 * tenant rewrite data the whole fleet reads. Shared reference data is curated centrally
 * (Admin SDK / scripts, or the operator — see `isOperator` in auth.util), never from a tenant
 * app. Mirrors `canWriteTenant()` in `firestore.rules`, which is the authoritative check — this
 * one exists so the UI can hide or disable the action rather than let the user hit a raw
 * PERMISSION_DENIED.
 *
 * A document carrying the {@link UHU_TENANT} marker is never writable through this generic path
 * (the uhu-* collections have their own rules), mirroring `canWriteTenantFor` in `firestore.rules`.
 *
 * @param operator whether the caller is the operator (admin of exactly ['bka']), who may also
 *        write {@link SYSTEM_TENANT} documents
 */
export function canWriteTenant(
  doc: { tenants?: string[] } | undefined | null,
  tenantId: string,
  operator = false
): boolean {
  return !!doc && Array.isArray(doc.tenants)
    && !doc.tenants.includes(UHU_TENANT)
    && (doc.tenants.includes(tenantId) || (operator && doc.tenants.includes(SYSTEM_TENANT)));
}

/* ────────────────────────── SHARED-vs-OWN RESOLUTION ──────────────────────────────────────
 * Everything below exists because {@link SYSTEM_TENANT} and copy-on-write forking do not
 * compose on their own.
 *
 * `FirestoreService.forkModel` splits a shared document in two writes: it `set`s the fork with
 * `tenants: [tenantId]`, and it `arrayRemove`s the tenant from the SOURCE so the tenant ends up
 * in exactly one definition. That second half is SKIPPED for a `['system']` source — the
 * tenant id was never in that array to remove. The tenant therefore ends up matched by BOTH
 * documents, and every lookup that assumed at most one match (`AppStore.getCategory`'s
 * `.find()`, `getTags`'s `[0]`) starts returning whichever one Firestore listed first: no
 * error, no warning, just the wrong vocabulary, intermittently.
 *
 * The fix is a read-side precedence rule rather than a schema field: A DOCUMENT NAMING THIS
 * TENANT BEATS A SHARED ONE. That is the same ladder `indexMenuDocsByName` already applies to
 * menu documents, and it needs no `excludedTenants[]` field, no extra query clause, and no
 * special case in `forkModel` beyond skipping that detach.
 */

/**
 * True when this document belongs to the given tenant ALONE — i.e. it may be edited in place
 * rather than forked. A document listing any other tenant (or the `'system'` sentinel) is
 * shared, and editing it would rewrite what everybody else reads.
 */
export function isOwnedBy(model: { tenants?: string[] }, tenantId: string): boolean {
  return model.tenants?.length === 1 && model.tenants[0] === tenantId;
}

/**
 * The id a tenant's copy-on-write fork of the shared document `okey` takes: `<okey>_<tenantId>`.
 *
 * Categories and tags are resolved by IDENTITY (`name`, `tagModel`) and their forks can be
 * randomly named — {@link pickForTenant} finds them. A CMS page and a section cannot: a page is
 * addressed by the id a menu url embeds (`/public/impressum/c-contentpage`) and a section by
 * the id its page lists, so the fork has to be findable FROM that id alone. This convention is
 * what makes it findable, and it predates the fork path — `PageService.read` has preferred
 * `<key>_<tenantId>` since menu documents started being shared (`welcome_p13`, `album_p13`),
 * which is why the fork adopts it rather than inventing a second rule.
 *
 * Keep read and write on this ONE definition: a fork written under a key `read()` does not look
 * for is invisible from the moment it is written, and nothing reports it — the tenant simply
 * keeps seeing the shared original and its own edit appears to have been lost.
 */
export function forkKeyFor(okey: string, tenantId: string): string {
  return `${okey}_${tenantId}`;
}

/**
 * The one document a tenant should actually use out of several that carry the same identity
 * (same category `name`, same `tagModel`, …), preferring its own copy over a shared one.
 *
 * Returns the first candidate whose `tenants[]` NAMES this tenant; failing that, the first
 * candidate at all — which is the `'system'` document in the normal case, and is also what
 * keeps a single un-forked shared document working unchanged.
 */
export function pickForTenant<T extends { tenants?: string[] }>(
  candidates: readonly T[], tenantId: string,
): T | undefined {
  return candidates.find(candidate => (candidate.tenants ?? []).includes(tenantId)) ?? candidates[0];
}

/**
 * Collapse a tenant-scoped list to ONE document per identity, applying {@link pickForTenant}
 * within each group — what a list view needs so a forked tenant does not see its own copy and
 * the shared original side by side. First-appearance order is preserved, so an ordered query
 * stays ordered.
 */
export function dedupeForTenant<T extends { tenants?: string[] }>(
  items: readonly T[], keyOf: (item: T) => string, tenantId: string,
): T[] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return [...groups.values()].map(group => pickForTenant(group, tenantId) as T);
}
