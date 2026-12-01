/**
 * Pure logic of dedupe-documents.ts: finding «Doubletten» in `docs` and rewriting every reference from the duplicates
 * to the one version that is kept. No I/O here — everything is unit-tested in dedupe-documents.logic.test.ts.
 *
 * A duplicate group is: same tenants, same file name (last segment of `fullPath`), same size, not archived, a file in
 * Storage (not an external link). The script then splits each group by the Storage md5 of every file, so two different
 * files that only share name and size are never merged.
 */

/** The fields of a `docs` record this migration reads. Everything else is carried along untouched. */
export interface StoredDoc {
  okey: string;
  tenants?: unknown;
  isArchived?: unknown;
  fullPath?: unknown;
  url?: unknown;
  size?: unknown;
  source?: unknown;
  hash?: unknown;
  folderKeys?: unknown;
  tags?: unknown;
  dateOfDocCreation?: unknown;
}

export interface DuplicateGroup {
  fileName: string;
  size: number;
  tenants: string[];
  docs: StoredDoc[];
}

/** One rewrite of the references of a group: the keys and paths of the losers become those of the keeper. */
export interface Rewrites {
  /** exact string values: loser okey → keeper okey, and `document.<loser>` → `document.<keeper>` (rating parentKey) */
  exact: Map<string, string>;
  /** substrings (bounded, see `replaceBounded`): loser url / fullPath / encoded fullPath → the keeper's */
  substrings: [from: string, to: string][];
}

/** Top-level fields of a document-shaped record that describe ITS OWN file: never redirected to another file. */
export const OWN_FILE_FIELDS = new Set(['fullPath', 'url', 'hash', 'mimeType', 'size']);
/** Collections whose records are documents (their top-level OWN_FILE_FIELDS stay as they are). */
export const DOCUMENT_COLLECTIONS = new Set(['docs', 'finance-documents']);

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

export function fileNameOf(fullPath: string): string {
  return fullPath.split('/').pop() ?? '';
}

/** A file in Storage that can take part in deduplication. */
export function isCandidate(doc: StoredDoc): boolean {
  if (doc.isArchived === true) return false;
  if (str(doc.source) === 'external') return false;
  const path = str(doc.fullPath);
  if (!path || /^https?:\/\//.test(path) || !fileNameOf(path)) return false;
  return typeof doc.size === 'number' && doc.size > 0;
}

/** Groups of ≥ 2 candidates sharing tenants, file name and size, largest groups first. */
export function groupDuplicates(docs: StoredDoc[], tenantId: string): DuplicateGroup[] {
  const groups = new Map<string, DuplicateGroup>();
  for (const doc of docs) {
    const tenants = [...strings(doc.tenants)].sort();
    if (!tenants.includes(tenantId) || !isCandidate(doc)) continue;
    const fileName = fileNameOf(str(doc.fullPath));
    const size = doc.size as number;
    const id = JSON.stringify([tenants, fileName, size]);
    const group = groups.get(id) ?? { fileName, size, tenants, docs: [] };
    group.docs.push(doc);
    groups.set(id, group);
  }
  return [...groups.values()]
    .filter((g) => g.docs.length > 1)
    .sort((a, b) => b.docs.length - a.docs.length || a.fileName.localeCompare(b.fileName));
}

/**
 * Splits a group by the md5 of each file in Storage. Docs whose file could not be read (`md5` missing) are returned as
 * `unverified` and are never merged. Only sub-groups of ≥ 2 remain.
 */
export function splitByContent(group: DuplicateGroup, md5ByPath: Map<string, string | undefined>): { groups: DuplicateGroup[]; unverified: StoredDoc[] } {
  const byMd5 = new Map<string, StoredDoc[]>();
  const unverified: StoredDoc[] = [];
  for (const doc of group.docs) {
    const md5 = md5ByPath.get(str(doc.fullPath));
    if (!md5) { unverified.push(doc); continue; }
    byMd5.set(md5, [...(byMd5.get(md5) ?? []), doc]);
  }
  const groups = [...byMd5.values()].filter((docs) => docs.length > 1).map((docs) => ({ ...group, docs }));
  return { groups, unverified };
}

const SHA256 = /^[0-9a-f]{64}$/;

/**
 * A key is rewritten wherever it occurs as a whole string value, in every collection of the tenant. That is only safe
 * for generated keys (20-char Firestore ids, 64-hex hashes): a hand-made key like `logo` would also hit unrelated values.
 */
export function isSafeKey(key: string): boolean {
  return key.length >= 16 && !/\s/.test(key);
}

/** How many records refer to each doc by its key, and how many by its url or path (several docs can share one path). */
export interface RefCounts { byKey: Map<string, number>; byPath: Map<string, number> }

/**
 * The version to keep: the one most referenced BY KEY (a key reference names exactly this doc, while a path can be
 * shared by all copies), then a doc keyed by its own SHA-256 (what every current upload gets, so a re-upload lands on
 * it), then the most referenced by path, then the oldest, then the smallest key (stable).
 */
export function pickKeeper(docs: StoredDoc[], refs: RefCounts): StoredDoc {
  const contentKeyed = (d: StoredDoc): number => (SHA256.test(d.okey) && d.okey === str(d.hash) ? 1 : 0);
  const n = (m: Map<string, number>, d: StoredDoc): number => m.get(d.okey) ?? 0;
  return [...docs].sort((a, b) =>
    n(refs.byKey, b) - n(refs.byKey, a)
    || contentKeyed(b) - contentKeyed(a)
    || n(refs.byPath, b) - n(refs.byPath, a)
    || storeDateOf(a).localeCompare(storeDateOf(b))
    || a.okey.localeCompare(b.okey))[0];
}

/** StoreDate (yyyyMMdd) or '99999999' when unknown, so an unknown date never wins «oldest». */
function storeDateOf(doc: StoredDoc): string {
  const d = str(doc.dateOfDocCreation);
  return /^\d{8}$/.test(d) ? d : '99999999';
}

export function buildRewrites(keeper: StoredDoc, losers: StoredDoc[]): Rewrites {
  const exact = new Map<string, string>();
  const substrings: [string, string][] = [];
  const keeperPath = str(keeper.fullPath);
  const keeperUrl = str(keeper.url);
  for (const loser of losers) {
    exact.set(loser.okey, keeper.okey);
    exact.set(`document.${loser.okey}`, `document.${keeper.okey}`);
    const url = str(loser.url);
    if (url && keeperUrl && url !== keeperUrl) substrings.push([url, keeperUrl]);
    const path = str(loser.fullPath);
    // a path contained in the keeper's own path would also rewrite the keeper's references: leave those alone
    if (path && path !== keeperPath && !keeperPath.includes(path)) {
      substrings.push([path, keeperPath]);
      const encoded = encodeURIComponent(path);
      if (encoded !== path) substrings.push([encoded, encodeURIComponent(keeperPath)]);
    }
  }
  // the longest first: a download url contains the encoded path
  substrings.sort((a, b) => b[0].length - a[0].length);
  return { exact, substrings };
}

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Replaces `from` by `to` where it is not part of a longer file name: `a.pdf` is replaced in `x/a.pdf?w=1` but not in
 * `x/a.pdf.bak` nor in `x/ba.pdf`. Returns the new string and the number of replacements.
 */
export function replaceBounded(value: string, from: string, to: string): [string, number] {
  if (!value.includes(from)) return [value, 0];
  let n = 0;
  const out = value.replace(new RegExp(`(?<![\\w.%-])${escape(from)}(?![\\w.%-])`, 'g'), () => { n++; return to; });
  return [out, n];
}

/**
 * Rewrites every reference in a stored record (deep: arrays, maps, nested section properties, html). Returns the new
 * record and how many values changed; the input is not modified. Top-level OWN_FILE_FIELDS of a document record stay.
 */
export function rewriteRecord(record: Record<string, unknown>, rewrites: Rewrites, isDocumentRecord: boolean): { record: Record<string, unknown>; changes: number } {
  let changes = 0;
  const walk = (value: unknown): unknown => {
    if (typeof value === 'string') {
      const exact = rewrites.exact.get(value);
      if (exact !== undefined) { changes++; return exact; }
      let out = value;
      for (const [from, to] of rewrites.substrings) {
        const [next, n] = replaceBounded(out, from, to);
        out = next;
        changes += n;
      }
      return out;
    }
    if (Array.isArray(value)) {
      const mapped = value.map(walk);
      return dedupeStringArray(value, mapped);
    }
    if (isPlainObject(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v)]));
    return value; // numbers, booleans, null, Timestamps, GeoPoints, DocumentReferences
  };
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    out[key] = isDocumentRecord && OWN_FILE_FIELDS.has(key) ? value : walk(value);
  }
  return { record: out, changes };
}

/** Two losers in one key list (`attachmentKeys: [l1, l2]`) both become the keeper: keep it once. */
function dedupeStringArray(before: unknown[], after: unknown[]): unknown[] {
  if (!after.every((v) => typeof v === 'string')) return after;
  const changed = after.some((v, i) => v !== before[i]);
  return changed ? [...new Set(after)] : after;
}

/** Firestore admin values with a prototype (Timestamp, GeoPoint, …) are left as they are. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** The keeper takes over the folders and tags of the losers, so it shows up everywhere they did. */
export function mergeIntoKeeper(keeper: StoredDoc, losers: StoredDoc[]): { folderKeys: string[]; tags: string } {
  const folderKeys = [...new Set([keeper, ...losers].flatMap((d) => strings(d.folderKeys)))];
  const tags = [...new Set([keeper, ...losers].flatMap((d) => str(d.tags).split(',').map((t) => t.trim()).filter(Boolean)))].join(',');
  return { folderKeys, tags };
}

/** Human-readable size, for the report. */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Merges the rewrites of several groups into one pass (longest substrings first). */
export function combineRewrites(all: Rewrites[]): Rewrites {
  const exact = new Map<string, string>();
  const substrings: [string, string][] = [];
  for (const r of all) {
    r.exact.forEach((to, from) => exact.set(from, to));
    substrings.push(...r.substrings);
  }
  substrings.sort((a, b) => b[0].length - a[0].length);
  return { exact, substrings };
}

/**
 * Builds a probe answering which candidate docs a record refers to (by key, `document.<key>`, url, path or encoded
 * path). Used to count references before the keeper is chosen, over every record of the tenant — so it is indexed: one
 * regex of all file names finds the few strings worth a closer look. A document record's own file fields do not count.
 */
export function makeReferenceProbe(candidates: StoredDoc[]): (record: Record<string, unknown>, isDocumentRecord: boolean) => { byKey: Set<string>; byPath: Set<string> } {
  const exact = new Map<string, string>();
  const byName = new Map<string, [needle: string, okey: string][]>();
  const add = (name: string, needle: string, okey: string): void => {
    if (!name || !needle) return;
    byName.set(name, [...(byName.get(name) ?? []), [needle, okey]]);
  };
  for (const c of candidates) {
    exact.set(c.okey, c.okey);
    exact.set(`document.${c.okey}`, c.okey);
    const path = str(c.fullPath);
    const name = fileNameOf(path);
    add(name, path, c.okey);
    add(encodeURIComponent(name), encodeURIComponent(path), c.okey);
    const url = str(c.url);
    if (url) add(url.includes(encodeURIComponent(name)) ? encodeURIComponent(name) : name, url, c.okey);
  }
  const names = [...byName.keys()].sort((a, b) => b.length - a.length);
  const nameRe = names.length > 0 ? new RegExp(names.map(escape).join('|'), 'g') : undefined;

  return (record, isDocumentRecord) => {
    const byKey = new Set<string>();
    const byPath = new Set<string>();
    const visit = (value: unknown): void => {
      if (typeof value === 'string') {
        const hit = exact.get(value);
        if (hit) byKey.add(hit);
        if (!nameRe) return;
        for (const m of new Set(value.match(nameRe) ?? [])) {
          for (const [needle, okey] of byName.get(m) ?? []) {
            if (!byPath.has(okey) && replaceBounded(value, needle, '')[1] > 0) byPath.add(okey);
          }
        }
      } else if (Array.isArray(value)) value.forEach(visit);
      else if (isPlainObject(value)) Object.values(value).forEach(visit);
    };
    for (const [key, value] of Object.entries(record)) {
      if (!(isDocumentRecord && OWN_FILE_FIELDS.has(key))) visit(value);
    }
    return { byKey, byPath };
  };
}

/**
 * JSON for backups that keeps Firestore types: a Timestamp becomes `{ __ts: [s, ns] }`, a GeoPoint `{ __geo: [lat, lng] }`.
 * Any other class instance (a DocumentReference, bytes, …) throws, so a record that could not be restored exactly is
 * never written.
 */
export function encodeValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(encodeValue);
  if (value === null || typeof value !== 'object') return value;
  if (isPlainObject(value)) {
    if ('__ts' in value || '__geo' in value) throw new Error('reserved backup marker in data');
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, encodeValue(v)]));
  }
  const v = value as { seconds?: unknown; nanoseconds?: unknown; latitude?: unknown; longitude?: unknown; toDate?: unknown };
  if (typeof v.seconds === 'number' && typeof v.nanoseconds === 'number' && typeof v.toDate === 'function') return { __ts: [v.seconds, v.nanoseconds] };
  if (typeof v.latitude === 'number' && typeof v.longitude === 'number') return { __geo: [v.latitude, v.longitude] };
  throw new Error(`unsupported value type ${Object.getPrototypeOf(value)?.constructor?.name ?? 'unknown'}`);
}

export function decodeValue(value: unknown, make: { timestamp: (s: number, ns: number) => unknown; geoPoint: (lat: number, lng: number) => unknown }): unknown {
  if (Array.isArray(value)) return value.map((v) => decodeValue(v, make));
  if (value === null || typeof value !== 'object') return value;
  const o = value as Record<string, unknown>;
  if (Array.isArray(o['__ts'])) return make.timestamp(o['__ts'][0] as number, o['__ts'][1] as number);
  if (Array.isArray(o['__geo'])) return make.geoPoint(o['__geo'][0] as number, o['__geo'][1] as number);
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, decodeValue(v, make)]));
}

/** A Firestore update time as a comparable string (same format as migrate-article-blocks). */
export function updateTimeOf(t: { seconds: number; nanoseconds: number }): string {
  return `${t.seconds}.${String(t.nanoseconds).padStart(9, '0')}`;
}

export function exitCodeOf(skipped: [key: string, reason: string][]): 0 | 2 {
  return skipped.length > 0 ? 2 : 0;
}
