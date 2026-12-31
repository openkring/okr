/**
 * One-off: email layout «SCS J->A» (junior becomes active member), a copy of «Logo-only» with the fixed text below the content.
 *   node scripts/seed-scs-junior-aktiv-email.mjs            # dry run
 *   node scripts/seed-scs-junior-aktiv-email.mjs --apply    # write
 * Creates one template and its version 1 in one batch; refuses when the template exists already.
 * The composer fills no first name, so the content slot comes first: the sender writes the salutation there.
 */
import { pathToFileURL } from 'node:url';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const SOURCE = 'email-layout-logo_scs';
const FOOTER = 'footer-email-default_scs';
const KEY = 'email-layout-junior-aktiv_scs';
const NAME = 'SCS J->A';
const BY = 'seed-scs-junior-aktiv-email';

/** One entry per paragraph, one string per line. */
const AFTER = [
  ['Gemäss Art. 2.3 unserer Statuten endet die Jugendmitgliedschaft mit dem 18. Lebensjahr. Wir möchten dich frühzeitig darauf aufmerksam machen, dass damit auch im Seeclub neue Rechte und Pflichten auf dich zukommen.'],
  ['Per Jahresende teilen wir dich in die Kategorie Aktive um. Ab Neujahr bist du also Aktivmitglied und bezahlst den vollen Jahresbeitrag von CHF 600 plus CHF 75 für den Schweizerischen Ruderverband (SRV), insgesamt CHF 675.'],
  ['Wenn du noch in Ausbildung bist, kannst du bis zum 25. Lebensjahr vom Ausbildungsrabatt von 50% profitieren. Du bezahlst dann weiterhin CHF 300 plus neu CHF 75 für den SRV, insgesamt CHF 375. Schicke mir dafür einfach eine Kopie deiner Legi, deiner Lehrlingsbestätigung oder eines ähnlichen Nachweises. Du erreichst mich per E-Mail oder im Chat der App.'],
  ['Als Aktivmitglied bist du voll stimmberechtigt und entscheidest an unseren Vereinsversammlungen über die Zukunft unseres Clubs mit.'],
  ['Ich wünsche dir einen erfolgreichen Start ins Erwachsenenleben.'],
  ['Liebe Grüsse', 'Bruno'],
];

const SLOT = '{{{content}}}';

/** Puts the fixed text below the one content slot. */
function below(half, after) {
  if (half.split(SLOT).length !== 2) throw new Error('expected exactly one content slot');
  return half.replace(SLOT, () => `${SLOT}${after}`);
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
      description: 'E-Mail an Jugendmitglieder, die 18 werden und per Jahresende zu den Aktiven wechseln. Schreibe als Inhalt nur die Anrede, z.B. «Liebe Anna». Der Text folgt darunter.',
      sampleData: JSON.stringify({ ...JSON.parse(source.sampleData), content: '<p>Liebe Anna</p>' }),
      status: 'published', currentVersion: 1, draftVersion: null,
      createdAt: now, createdBy: BY, updatedAt: now, updatedBy: BY,
    },
    version: {
      ...published, version: 1, status: 'published', changelog: 'Kopie von Logo-only mit festem Text',
      html: below(published.html, AFTER.map((lines) => `${indent}<p style="margin:16px 0 0;">${lines.join('<br>')}</p>`).join('')),
      text: below(published.text, AFTER.map((lines) => `\n\n${lines.join('\n')}`).join('')),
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
