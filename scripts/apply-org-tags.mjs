/**
 * Topic tags for organisations (Finanz, IT, Industrie, …).
 *
 *   node scripts/apply-org-tags.mjs --csv=<file> [--write]      dry run unless --write
 *   node scripts/apply-org-tags.mjs --tags-only [--write]       step 1 only, no org is read or changed
 *
 * 1. Adds the topic tags to the SHARED tag definition for `org` (the one of tenant `system`, read by every tenant).
 * 2. Appends the tags of the CSV (columns `key` and `tags`, German names) to the orgs; existing tags stay.
 *    With the columns name/prevName and type/prevType it also writes a changed name or type, but only if the org
 *    still has the previous value. Triggers carry both on to memberships, workrels and addresses.
 * 3. Turns tags stored as plain German names into their key, in every org.
 *
 * Run --write only once the apps are released with the labels (`tag.*` in libs/shared/i18n/src/root), otherwise
 * the chips show the raw key. Idempotent. The CSV is private data and stays outside this public repo.
 */
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { readFileSync } from 'node:fs';
import { TOPIC_TAG_KEYS, splitTags, toTagKeys } from './org-tags.mjs';

const TENANT = 'bka';
const WRITE = process.argv.includes('--write');
const csv = process.argv.find((a) => a.startsWith('--csv='))?.slice(6);
const TAGS_ONLY = process.argv.includes('--tags-only');
if (Boolean(csv) === TAGS_ONLY) { console.error('usage: node scripts/apply-org-tags.mjs (--csv=<file> | --tags-only) [--write]'); process.exit(1); }

function parseCsv(text) {
  const rows = [[]];
  let cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ',') { rows.at(-1).push(cell); cell = ''; }
    else if (c === '\n') { rows.at(-1).push(cell.replace(/\r$/, '')); cell = ''; rows.push([]); }
    else cell += c;
  }
  if (cell || rows.at(-1).length) rows.at(-1).push(cell); else rows.pop();
  const [head, ...body] = rows;
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}

const ORG_TYPES = ['association', 'legalEntity', 'authority', 'party'];
const wanted = new Map();
const edits = new Map();
for (const row of TAGS_ONLY ? [] : parseCsv(readFileSync(csv, 'utf8').replace(/^\uFEFF/, ''))) {
  const keys = toTagKeys(row.tags);
  const unknown = keys.filter((k) => !TOPIC_TAG_KEYS.includes(k));
  if (unknown.length) throw new Error(`${row.name}: unknown tag ${unknown.join(', ')}`);
  if (wanted.has(row.key)) throw new Error(`${row.key} is in the CSV twice`);
  wanted.set(row.key, keys);
  if (row.prevType && row.type !== row.prevType && !ORG_TYPES.includes(row.type)) throw new Error(`${row.name}: unknown type ${row.type}`);
  edits.set(row.key, row);
}

initializeApp({ projectId: 'bkaiser-org' });
const db = getFirestore();
const ops = [];

const definitions = (await db.collection('tags').where('tagModel', '==', 'org').get()).docs.filter((d) => !d.data().isArchived);
const shared = definitions.filter((d) => d.data().tenants?.includes('system'));
if (shared.length !== 1) throw new Error(`expected one shared org tag definition, found ${shared.length}`);
const defined = splitTags(shared[0].data().tags);
const added = TOPIC_TAG_KEYS.filter((k) => !defined.includes(k));
if (added.length) ops.push((b) => b.update(shared[0].ref, { tags: [...defined, ...added].join(', ') }));

const perTag = {};
const missing = new Set(wanted.keys());
const skipped = [];
let changed = 0;
const typeChanges = {}, nameChanges = [], conflicts = [];
for (const doc of TAGS_ONLY ? [] : (await db.collection('orgs').get()).docs) {
  const org = doc.data();
  missing.delete(doc.id);
  let proposal = wanted.get(doc.id) ?? [];
  if (proposal.length && (org.isArchived || !org.tenants?.includes(TENANT))) { skipped.push(org.name); proposal = []; }
  const before = splitTags(org.tags);
  const after = [...new Set([...toTagKeys(org.tags), ...proposal])];
  const patch = after.join() === before.join() ? {} : { tags: after.join(',') };
  const edit = org.isArchived ? undefined : edits.get(doc.id);
  for (const [field, prev] of [['type', edit?.prevType], ['name', edit?.prevName]]) {
    if (!prev || edit[field] === prev || org[field] === edit[field]) continue;
    if (org[field] !== prev) { conflicts.push(`${org.name}: ${field} is ${org[field]}, expected ${prev}`); continue; }
    patch[field] = edit[field];
    if (field === 'name') nameChanges.push(`${prev} → ${edit.name}`);
    else typeChanges[`${prev} → ${edit.type}`] = (typeChanges[`${prev} → ${edit.type}`] ?? 0) + 1;
  }
  if (Object.keys(patch).length === 0) continue;
  if (patch.type || patch.name) {
    patch.index = String(org.index ?? '').replace(/\bot:\S+/, () => `ot:${patch.type ?? org.type}`);
    if (patch.name) patch.index = patch.index.replace(`n:${org.name}`, () => `n:${patch.name}`);
  }
  changed++;
  for (const t of after.filter((x) => !before.includes(x))) perTag[t] = (perTag[t] ?? 0) + 1;
  ops.push((b) => b.update(doc.ref, patch));
}

console.log(JSON.stringify({
  mode: WRITE ? 'WRITE' : 'DRY RUN',
  sharedDefinition: shared[0].id, addedToDefinition: added,
  ownDefinitionsNotTouched: definitions.filter((d) => d !== shared[0]).map((d) => d.data().tenants?.join()),
  orgsChanged: changed, perTag, typeChanges, nameChanges, conflicts, skipped, notFound: [...missing],
}, null, 2));
if (!WRITE) { console.log('Dry run — pass --write to apply.'); process.exit(0); }

for (let i = 0; i < ops.length; i += 400) {
  const batch = db.batch();
  for (const op of ops.slice(i, i + 400)) op(batch);
  await batch.commit();
}
console.log(`committed ${ops.length} operations`);
