/**
 * Seed for 1.239 «Vektorzeichnung», for EVERY tenant (every `app-config` doc):
 *
 * 1. category: the `document_type` list the tenant sees gets the item `drawing` (the type of a drawing
 *    version, `DRAWING_DOCUMENT_TYPE`). The list a tenant sees is its own one, else the shared one
 *    (`tenants` contains 'system') — the same choice as `AppStore.getCategory` (`pickForTenant`). A shared
 *    list is written once for all the tenants that read it. Its label comes from the app bundle
 *    (`@content/document/feature.document_type.drawing.label`), so an app released before 1.239 shows the raw
 *    key in its type filter: run the category part after the release (`--folders-only` before it).
 * 2. folder: `folders/<tenantId>-drawings` is created when missing, with exactly the shape
 *    `DrawingFileService.ensureDrawingsFolder` writes (name/title `drawings`, `membersMayUpload: true`,
 *    `ownerKey: ''`). The rules reserve `*-drawings` keys for content managers, so a member's first save
 *    can never create it; this seed makes it exist for every tenant (owner decision «open folder»).
 *    An existing folder is never overwritten; one with another shape is reported (WARN) for a decision by hand.
 *
 * Idempotent: a second run reports only `=` lines. Every write is compare-and-set (category: a transaction
 * that re-reads the list; folder: `create`, which fails when the doc appeared meanwhile).
 *
 * Usage:
 *   node scripts/seed-drawing-document-type.mjs                    # dry run (default): prints the plan per tenant
 *   node scripts/seed-drawing-document-type.mjs --apply            # writes category item + folders
 *   node scripts/seed-drawing-document-type.mjs --folders-only     # only the folders (dry run; add --apply to write)
 *
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { argv, exit } from 'node:process';

const PROJECT_ID = 'bkaiser-org';
const CATEGORY_NAME = 'document_type';
const DRAWING_TYPE = 'drawing';                 // DRAWING_DOCUMENT_TYPE (instruments-vectordraw-data-access)
const DRAWING_ITEM = { name: DRAWING_TYPE, icon: 'edit' };
const FOLDER_NAME = 'drawings';                 // DRAWINGS_FOLDER_NAME (instruments-vectordraw-data-access)

const apply = argv.includes('--apply');
const foldersOnly = argv.includes('--folders-only');
const unknown = argv.slice(2).filter((a) => !['--apply', '--folders-only'].includes(a));
if (unknown.length) {
  console.error(`unknown argument(s): ${unknown.join(' ')}\nusage: node scripts/seed-drawing-document-type.mjs [--folders-only] [--apply]`);
  exit(1);
}

/** `drawingsFolderKey(tenantId)` */
const folderKey = (tenantId) => `${tenantId}-${FOLDER_NAME}`;

/** The folder as `ensureDrawingsFolder` creates it: `new FolderModel(tenantId)` + its four settings, okey stripped. */
function drawingsFolder(tenantId) {
  return {
    name: FOLDER_NAME,
    description: '',
    title: FOLDER_NAME,
    parents: [],
    membersMayUpload: true,
    ownerKey: '',
    coverDocumentKey: '',
    matrixRoomId: '',
    tags: '',
    tenants: [tenantId],
    isArchived: false,
    index: `n:${FOLDER_NAME}`,
  };
}

/** Why an existing folder is not the drawings folder, or '' when it is. */
function folderProblem(tenantId, data) {
  const problems = [];
  if (data.name !== FOLDER_NAME) problems.push(`name ${JSON.stringify(data.name)}`);
  if ((data.ownerKey ?? '') !== '') problems.push(`ownerKey ${JSON.stringify(data.ownerKey)}`);
  if (data.membersMayUpload !== true) problems.push(`membersMayUpload ${data.membersMayUpload}`);
  if (data.isArchived === true) problems.push('archived');
  if (!(data.tenants ?? []).includes(tenantId)) problems.push(`tenants [${data.tenants ?? []}]`);
  return problems.join(', ');
}

/** `pickForTenant`: the tenant's own list first, else the shared ('system') one. */
function listFor(tenantId, lists) {
  return lists.find((l) => (l.tenants ?? []).includes(tenantId))
    ?? lists.find((l) => (l.tenants ?? []).includes('system'));
}

const hasDrawing = (items) => (items ?? []).some((i) => i?.name === DRAWING_TYPE);

if (!getApps().length) initializeApp({ projectId: PROJECT_ID });
const db = getFirestore();

// ── read ──
const [configSnap, categorySnap] = await Promise.all([
  db.collection('app-config').get(),
  db.collection('categories').where('name', '==', CATEGORY_NAME).get(),
]);
const tenants = configSnap.docs.map((d) => d.id).sort();
const lists = categorySnap.docs
  .map((d) => ({ id: d.id, ...d.data() }))
  .filter((l) => l.isArchived !== true);
const folderSnaps = await db.getAll(...tenants.map((t) => db.doc(`folders/${folderKey(t)}`)));
const folders = new Map(tenants.map((t, i) => [t, folderSnaps[i]]));

// ── plan ──
const listWrites = new Map();   // list id → tenants that read it
const folderWrites = [];
let warnings = 0;

console.log(`seed-drawing-document-type ${apply ? '(APPLY)' : '(dry run)'}${foldersOnly ? ' — folders only' : ''}`);
console.log(`tenants: ${tenants.join(', ')}\n`);
for (const tenantId of tenants) {
  const lines = [];
  if (!foldersOnly) {
    const list = listFor(tenantId, lists);
    if (!list) {
      lines.push(`WARN category ${CATEGORY_NAME}: no list visible to this tenant — decide by hand`);
      warnings++;
    } else if (hasDrawing(list.items)) {
      lines.push(`=    category ${CATEGORY_NAME} (${list.id}): has ${DRAWING_TYPE}`);
    } else {
      lines.push(`+    category ${CATEGORY_NAME} (${list.id}${list.tenants?.includes(tenantId) ? '' : ', shared'}): add item ${DRAWING_TYPE}`);
      listWrites.set(list.id, [...(listWrites.get(list.id) ?? []), tenantId]);
    }
  }
  const snap = folders.get(tenantId);
  if (!snap.exists) {
    lines.push(`+    folder folders/${folderKey(tenantId)}: create`);
    folderWrites.push(tenantId);
  } else {
    const problem = folderProblem(tenantId, snap.data());
    if (problem) {
      lines.push(`WARN folder folders/${folderKey(tenantId)} exists but is not the drawings folder (${problem}) — decide by hand`);
      warnings++;
    } else {
      lines.push(`=    folder folders/${folderKey(tenantId)}: exists`);
    }
  }
  console.log(`${tenantId}:\n  ${lines.join('\n  ')}`);
}

console.log(`\nplan: ${listWrites.size} category list(s) to extend, ${folderWrites.length} folder(s) to create, ${warnings} warning(s)`);
if (!apply) {
  console.log('dry run — nothing written. Re-run with --apply to write.');
  exit(0);
}

// ── apply ──
for (const [listId, readers] of listWrites) {
  const ref = db.doc(`categories/${listId}`);
  const added = await db.runTransaction(async (tx) => {
    const fresh = await tx.get(ref);
    if (!fresh.exists || fresh.data().isArchived === true) throw new Error(`categories/${listId} vanished or was archived — re-run the dry run`);
    const items = fresh.data().items ?? [];
    if (hasDrawing(items)) return false;
    tx.update(ref, { items: [...items, DRAWING_ITEM] });
    return true;
  });
  console.log(`${added ? 'added' : 'already had'} ${DRAWING_TYPE} in categories/${listId} (read by ${readers.join(', ')})`);
}
for (const tenantId of folderWrites) {
  const ref = db.doc(`folders/${folderKey(tenantId)}`);
  try {
    await ref.create(drawingsFolder(tenantId));
    console.log(`created folders/${folderKey(tenantId)}`);
  } catch (e) {
    // ALREADY_EXISTS (6): created meanwhile (a content manager's first save) — fine, but check its shape
    if (e?.code === 6) console.log(`folders/${folderKey(tenantId)} appeared meanwhile — re-run the dry run to check it`);
    else throw e;
  }
}
console.log('done');
