/**
 * ONE-TIME DATA FIX (2026-11-29) — the width of an email layout (Vorlage) comes from the layout itself:
 *
 *   every live `emailLayout` template whose published version writes the fixed seeded width
 *
 *     @media … (min-width: 520px)   .u-row { width: 500px }   <div style="max-width:500px; …">
 *
 *   gets ONE new published version that writes `{{mail_width}}px` and `{{mail_breakpoint}}px` instead (the server fills them
 *   from the template's `mailWidth`: 500 / 520, or 700 / 720 for a wide layout), and the template doc gets `mailWidth: 500`
 *   when it has none. Nothing changes how a mail looks until somebody switches a Vorlage to wide.
 *
 *   Versions are immutable: the old one stays as it is (the history shows it), the new one is `max(version) + 1` with the
 *   changelog «Breite aus der Vorlage». A template with an open draft is skipped (its draft would collide); publish or discard
 *   the draft and run again. A layout that writes no seeded width (the plain one, a hand-made one) is left alone.
 *
 * ORDER: deploy the functions FIRST (`renderEmail` fills `mail_width` / `mail_breakpoint`). An older server leaves both empty,
 *        and the layout would lose its width. The app needs no release for this script.
 *
 * Usage:
 *   node scripts/migrate-mail-layout-width.mjs              # dry run (default)
 *   node scripts/migrate-mail-layout-width.mjs --apply      # perform the writes
 *
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */

import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

/** The seeded widths, exactly as `scripts/email-templates/layout-*.html` wrote them before. */
const REPLACEMENTS = [
  [/min-width: 520px/g, 'min-width: {{mail_breakpoint}}px'],
  [/max-width: 520px/g, 'max-width: {{mail_breakpoint}}px'],
  [/width: 500px !important/g, 'width: {{mail_width}}px !important'],
  [/max-width:500px;/g, 'max-width:{{mail_width}}px;'],
];
const NORMAL_WIDTH = 500;
const CHANGELOG = 'Breite aus der Vorlage (mail_width)';

const apply = process.argv.includes('--apply');
const verb = (done) => (apply ? done.padEnd(7) : 'would  ');

/** `yyyyMMdd`, as `getTodayStr(DateFormat.StoreDate)` writes it */
function today() {
  const d = new Date();
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
}

function sized(html) {
  let out = html;
  let count = 0;
  for (const [pattern, to] of REPLACEMENTS) {
    out = out.replace(pattern, () => {
      count++;
      return to;
    });
  }
  return { html: out, count };
}

async function main() {
  if (!getApps().length) initializeApp();
  const db = getFirestore();
  console.log(`${apply ? 'APPLY' : 'DRY RUN'}\n`);

  const templates = (await db.collection('templates').where('kind', '==', 'emailLayout').get()).docs;
  for (const doc of templates) {
    const t = doc.data();
    if (t.isArchived) continue;
    if (t.draftVersion) {
      console.warn(`  WARN    templates/${doc.id} has an open draft (v${t.draftVersion}) — skipped, run again once it is published or discarded`);
      continue;
    }
    const current = t.currentVersion ?? 0;
    if (current < 1) {
      console.log(`  skip    templates/${doc.id} — never published`);
      continue;
    }
    const versions = await doc.ref.collection('versions').get();
    const currentVersion = versions.docs.find((v) => v.id === String(current))?.data();
    if (!currentVersion) {
      console.warn(`  WARN    templates/${doc.id} — current version ${current} not found`);
      continue;
    }
    const html = currentVersion.html ?? '';
    const { html: next, count } = sized(html);
    const patch = t.mailWidth === undefined ? { mailWidth: NORMAL_WIDTH } : {};
    if (count === 0) {
      const why = html.includes('{{mail_width}}') ? 'writes mail_width already' : 'no seeded width';
      if (Object.keys(patch).length > 0) {
        if (apply) await doc.ref.update(patch);
        console.log(`  ${verb('update')} templates/${doc.id}.mailWidth = ${NORMAL_WIDTH} (${why})`);
      } else {
        console.log(`  skip    templates/${doc.id} — ${why}`);
      }
      continue;
    }
    const version = Math.max(...versions.docs.map((v) => Number(v.data().version ?? v.id) || 0)) + 1;
    const now = today();
    if (apply) {
      await doc.ref.collection('versions').doc(String(version)).set({
        ...currentVersion, version, html: next, status: 'published', changelog: CHANGELOG,
        publishedAt: now, publishedBy: 'migration', createdAt: now, createdBy: 'migration',
      });
      await doc.ref.update({ ...patch, status: 'published', currentVersion: version, updatedAt: now, updatedBy: 'migration' });
    }
    console.log(`  ${verb('publish')} templates/${doc.id} v${current} → v${version} (${count} widths)${patch.mailWidth ? `, mailWidth = ${NORMAL_WIDTH}` : ''}`);
  }

  if (!apply) console.log('\nRe-run with --apply to write.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
