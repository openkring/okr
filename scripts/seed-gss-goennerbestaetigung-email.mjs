/**
 * One-off: email layout «GSS definitive Gönnerbestätigung», a copy of «GSS Logo-only» with the fixed text around the content.
 *   node scripts/seed-gss-goennerbestaetigung-email.mjs            # dry run
 *   node scripts/seed-gss-goennerbestaetigung-email.mjs --apply    # write
 * Creates one template and its version 1 in one batch; refuses when the template exists already.
 */
import { pathToFileURL } from 'node:url';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const SOURCE = 'email-layout-logo-gss_scs';
const FOOTER = 'footer-email-default-gss_scs';
/** The key `BOOKING_ACTIONS` preselects for a definitive receipt (libs/finance/booking/util). */
export const KEY = 'email-layout-gss-goennerbestaetigung_scs';
const NAME = 'GSS definitive Gönnerbestätigung';
const BY = 'seed-gss-goennerbestaetigung-email';

const GREETING = '{{#if greeting}}{{greeting}}{{else}}Liebe Gönnerin, lieber Gönner{{/if}}';
const BEFORE = [
  GREETING,
  'Wir danken dir herzlich für deine grosszügige Spende zugunsten des Jugendsports im Seeclub Stäfa. Im Anhang findest du die definitive Gönnerbestätigung für deine Zuwendungen an den Gönnerverein im vergangenen Jahr. Du kannst sie für deine Steuererklärung verwenden.',
  'Falls du ein Konto in der Seeclub-App hast, kannst du dort übrigens jederzeit unter «Finanzen / Meine Rechnungen» eine vorläufige Gönnerbestätigung herunterladen.',
];
const AFTER = [['Mit besten Grüssen'], ['Bruno Kaiser, Kassier', 'Gönnerverein Seeclub Stäfa (GSS)']];

const SLOT = '{{{content}}}';
const paragraph = (text) => `<p style="margin:0 0 16px;">${text}</p>`;

/** Puts the fixed text around the one content slot. */
function around(half, before, after) {
  if (half.split(SLOT).length !== 2) throw new Error('expected exactly one content slot');
  return half.replace(SLOT, () => `${before}${SLOT}${after}`);
}

export async function build(db) {
  const ref = db.doc(`templates/${SOURCE}`);
  const source = (await ref.get()).data();
  if (source?.footerKey !== FOOTER || !source.currentVersion) throw new Error(`${SOURCE} is not published with the footer ${FOOTER}`);
  const published = (await ref.collection('versions').doc(String(source.currentVersion)).get()).data();
  if (published?.status !== 'published') throw new Error(`${SOURCE} has no published version`);
  const d = new Date();
  const now = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const indent = '\n                ';
  return {
    doc: {
      ...source, name: NAME, index: `n:${NAME} c:${source.category} l:${source.language}`,
      description: 'E-Mail zur definitiven Gönnerbestätigung eines vergangenen Jahres, mit der persönlichen Anrede. Was du beim Senden dazu schreibst, steht vor dem Gruss.',
      status: 'published', currentVersion: 1, draftVersion: null,
      createdAt: now, createdBy: BY, updatedAt: now, updatedBy: BY,
    },
    version: {
      ...published, version: 1, status: 'published', changelog: 'Kopie von GSS Logo-only mit festem Text',
      html: around(published.html, BEFORE.map(paragraph).join(indent) + indent,
        `${indent}${AFTER.map((lines) => paragraph(lines.join('<br>')).replace('margin:0 0 16px', 'margin:16px 0 0')).join(indent)}`),
      text: around(published.text, `${BEFORE.join('\n\n')}\n\n`, `\n\n${AFTER.map((lines) => lines.join('\n')).join('\n\n')}`),
      publishedAt: now, publishedBy: BY, createdAt: now, createdBy: BY,
    },
  };
}

async function main() {
  const apply = process.argv.includes('--apply');
  initializeApp({ projectId: 'bkaiser-org' });
  const db = getFirestore();
  const { doc, version } = await build(db);
  const ref = db.doc(`templates/${KEY}`);
  if ((await ref.get()).exists) throw new Error(`templates/${KEY} exists already`);
  console.log(`CREATE  ${KEY} v1 «${doc.name}» -> footer ${doc.footerKey}\n\n${version.text}`);
  if (apply) await db.batch().create(ref, doc).create(ref.collection('versions').doc('1'), version).commit();
  console.log(apply ? '\nWritten.' : '\nDry run, nothing written. Pass --apply to write.');
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main().catch((e) => { console.error(e.message); process.exit(1); });
