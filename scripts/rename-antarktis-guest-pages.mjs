/**
 * Renames and sorts the «Mehr zur Reise» cards of the journal 2027antarktis (tenant bkg).
 *
 * A card shows `pages/<key>.title`, and the cards follow the order of `journals/<key>.guestPageUrls`.
 * The page keys (and so every link) stay as they are.
 *
 * Run with:  node scripts/rename-antarktis-guest-pages.mjs            (DRY RUN, writes nothing)
 *            node scripts/rename-antarktis-guest-pages.mjs --apply    (writes)
 * Requires:  gcloud auth application-default login  (or GOOGLE_APPLICATION_CREDENTIALS)
 *
 * Idempotent. Stops without writing when a title is neither the old nor the new one, or when the
 * journal lists other pages than the six below: somebody changed them in the app since.
 */
import { applicationDefault, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { argv } from 'node:process';

const APPLY = argv.includes('--apply');
const JOURNAL_KEY = '6c7ae4f2-c83c-4ca0-b15b-c7a06e2c4157';

/** In the wanted order. */
const PAGES = [
  { key: 'antarktis-live-view', from: 'Live View', to: 'Live' },
  { key: 'antarktis-schiff', from: 'Schiff', to: 'Hanseatic Inspiration' },
  { key: 'antarktis-fauna-album', from: 'Fauna Album', to: 'Fauna' },
  { key: 'antarktis-flora-album', from: 'Flora Album', to: 'Flora' },
  { key: 'antarktis-geschichte-album', from: 'Geschichte Album', to: 'Geschichte' },
  { key: 'antarktis-geographie-album', from: 'Geographie Album', to: 'Geographie' },
];

initializeApp({ credential: applicationDefault(), projectId: 'bkaiser-org' });
const db = getFirestore();
const journalRef = db.collection('journals').doc(JOURNAL_KEY);
const pageRefs = PAGES.map(({ key }) => db.collection('pages').doc(key));
const urls = PAGES.map(({ key }) => `/private/${key}/c-contentpage`);

await db.runTransaction(async (tx) => {
  const [journal, ...pages] = await tx.getAll(journalRef, ...pageRefs);
  const current = journal.get('guestPageUrls') ?? [];
  if ([...current].sort().join('\n') !== [...urls].sort().join('\n')) throw new Error(`unexpected page list: ${current.join(', ')}`);
  pages.forEach((page, i) => {
    const title = page.get('title');
    const { key, from, to } = PAGES[i];
    if (title !== from && title !== to) throw new Error(`unexpected title of ${key}: ${title}`);
    console.log(title === to ? `= ${key}: ${to}` : `~ ${key}: ${from} → ${to}`);
    if (APPLY && title !== to) tx.update(page.ref, { title: to });
  });
  const sorted = current.join('\n') === urls.join('\n');
  console.log(`${sorted ? '=' : '~'} order: ${PAGES.map(({ to }) => to).join(', ')}`);
  if (APPLY && !sorted) tx.update(journalRef, { guestPageUrls: urls });
});
console.log(APPLY ? 'written.' : 'DRY RUN, nothing written. Add --apply to write.');
