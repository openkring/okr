#!/usr/bin/env node
/**
 * Backfill for spec 3.2 §14 (CMS full-text index): rebuilds `pages.index` and `sections.index`
 * with the title tokens the services write on create/update since §14 shipped —
 *   page    `n:name k:okey tt:<title tokens>`                      (getPageIndex)
 *   section `n:name t:type tt:<title tokens> st:<subTitle tokens>` (getSectionIndex)
 * Documents written before §14 still carry the narrow index and are not found by title.
 *
 *   node scripts/reindex-cms.mjs            dry run: report the docs whose index differs
 *   node scripts/reindex-cms.mjs --write    rewrite those indexes
 *
 * Top-level `pages` and `sections` only (all tenants, archived included); the journal's
 * `journals/{key}/sections` subcollection is not touched. Only docs whose index differs are written,
 * so a second run changes nothing. Uses Application Default Credentials against project bkaiser-org,
 * like the other backfills.
 */
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const write = process.argv.slice(2).includes('--write');

if (!getApps().length) initializeApp({ projectId: 'bkaiser-org' });
const db = getFirestore();

/** Mirror of libs/shared/util-core/src/lib/tokenize.util.ts. Keep in sync. */
const STOP_WORDS = new Set([
  'der', 'die', 'das', 'und', 'oder', 'aber', 'ein', 'eine', 'einen', 'einem', 'einer', 'dem', 'den', 'des',
  'im', 'in', 'am', 'an', 'auf', 'aus', 'bei', 'fuer', 'mit', 'nach', 'von', 'vor', 'zu', 'zum', 'zur',
  'ist', 'sind', 'war', 'waren', 'nicht', 'auch', 'als', 'wie', 'es', 'er', 'sie', 'wir', 'ihr',
  'the', 'and', 'or', 'but', 'for', 'with', 'from', 'into', 'onto', 'of', 'to', 'in', 'on', 'at', 'by',
  'is', 'are', 'was', 'were', 'not', 'as', 'it', 'this', 'that', 'these', 'those', 'a', 'an'
]);

function buildSearchTokens(text, maxLength = 1000) {
  if (!text) return '';
  const capped = text.length > 50_000 ? text.slice(0, 50_000) : text;
  const normalized = capped.replace(/<[^>]*>/g, ' ').toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '');
  const tokens = normalized.split(/[^a-z0-9]+/).filter((t) => t.length > 1 && !STOP_WORDS.has(t));
  let result = [...new Set(tokens)].join(' ');
  if (result.length > maxLength) {
    result = result.slice(0, maxLength);
    const lastSpace = result.lastIndexOf(' ');
    if (lastSpace > 0) result = result.slice(0, lastSpace);
  }
  return result;
}

/** Mirror of getPageIndex (libs/cms/page/util/src/lib/page.util.ts); okey = document id. */
const getPageIndex = (page, okey) => 'n:' + page.name + ' k:' + okey + ' tt:' + buildSearchTokens(page.title);

/** Mirror of getSectionIndex (libs/cms/section/util/src/lib/section.util.ts). */
const getSectionIndex = (section) =>
  'n:' + section.name + ' t:' + section.type +
  ' tt:' + buildSearchTokens(section.title) +
  ' st:' + buildSearchTokens(section.subTitle);

async function diffCollection(name, indexOf) {
  const snap = await db.collection(name).get();
  const diffs = snap.docs
    .map((d) => ({ ref: d.ref, old: d.data().index ?? '', index: indexOf(d.data(), d.id) }))
    .filter((p) => p.index !== p.old);
  console.log(`${name}: ${snap.size} docs, ${diffs.length} with a differing index`);
  if (!write) {
    for (const p of diffs.slice(0, 5)) console.log(`  ${JSON.stringify(p.old)}  ->  ${JSON.stringify(p.index)}`);
    if (diffs.length > 5) console.log(`  … and ${diffs.length - 5} more (run with --write)`);
  }
  return diffs;
}

const diffs = [
  ...(await diffCollection('pages', getPageIndex)),
  ...(await diffCollection('sections', getSectionIndex)),
];
if (!write) process.exit(0);

let batch = db.batch();
let inBatch = 0;
for (const p of diffs) {
  batch.update(p.ref, { index: p.index });
  if (++inBatch === 400) {
    await batch.commit();
    batch = db.batch();
    inBatch = 0;
  }
}
if (inBatch > 0) await batch.commit();
console.log(`${diffs.length} CMS indexes written`);
