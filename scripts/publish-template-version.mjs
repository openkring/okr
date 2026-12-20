/**
 * Publishes scripts/templates/<template-id>.hbs as a NEW version of a template that already exists in
 * Firestore. Earlier versions stay untouched (seed-template.mjs would overwrite version 1 instead).
 *
 * Dry run:   node scripts/publish-template-version.mjs <template-id> "<changelog>"
 * Write:     node scripts/publish-template-version.mjs <template-id> "<changelog>" --apply
 * Requires:  gcloud auth application-default login  (or GOOGLE_APPLICATION_CREDENTIALS)
 *
 * Refuses when an open draft differs from the published version: somebody is editing it in the app.
 * css, partials and assets are carried over from the published version.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const apply = process.argv.includes('--apply');
const [templateId, changelog] = process.argv.slice(2).filter((a) => a !== '--apply');
if (!templateId || !/^[\w-]+$/.test(templateId) || !changelog) {
  console.error('Usage: node scripts/publish-template-version.mjs <template-id> "<changelog>" [--apply]');
  process.exit(1);
}

const dir = join(dirname(fileURLToPath(import.meta.url)), 'templates');
const html = readFileSync(join(dir, `${templateId}.hbs`), 'utf8');

initializeApp({ projectId: 'bkaiser-org' });
const db = getFirestore();
const ref = db.collection('templates').doc(templateId);

const content = (v) => JSON.stringify([v?.html, v?.css ?? '', Object.entries(v?.partials ?? {}).sort(), v?.assets ?? []]);

const result = await db.runTransaction(async (tx) => {
  const template = (await tx.get(ref)).data();
  if (!template?.currentVersion) throw new Error(`templates/${templateId} does not exist or was never published`);
  const versions = (await tx.get(ref.collection('versions'))).docs.map((d) => d.data());
  const current = versions.find((v) => v.version === template.currentVersion);
  if (!current) throw new Error(`published version ${template.currentVersion} is missing`);
  if (current.html === html) return 'nothing to do: the published version already has this content';
  const draft = versions.find((v) => v.version === template.draftVersion);
  if (draft && content(draft) !== content(current)) {
    throw new Error(`draft version ${draft.version} holds unpublished changes; publish or discard it in the app first`);
  }
  const next = 1 + Math.max(...versions.map((v) => v.version));
  const summary = `templates/${templateId}: version ${template.currentVersion} -> ${next} (tenants: ${template.tenants})`;
  if (!apply) return `DRY RUN ${summary}`;

  const now = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  tx.create(ref.collection('versions').doc(String(next)), {
    ...current, version: next, html, changelog, status: 'published',
    createdAt: now, createdBy: 'script', publishedAt: now, publishedBy: 'script',
  });
  tx.update(ref, { currentVersion: next, draftVersion: null, status: 'published', updatedAt: now, updatedBy: 'script' });
  return `PUBLISHED ${summary}`;
});
console.log(result);
