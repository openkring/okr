/**
 * Seeds the `system` category list `uhu-topics` — the fixed, Kring-owned topic list of «Users help users»
 * (spec 1.188 §5): accounting, invoices, member fees, website, CMS, forms, chat, calendar, groups, persons,
 * app installation.
 *
 * The list is a plain `CategoryListModel` on the `system` sentinel tenant (read by every tenant, written only
 * centrally). Its labels are translation keys, not text: `i18n: '@social/uhu/util'` + `translateItems: true`, so the
 * label of an item is `@social/uhu/util.uhu-topics.<item>.label` — the five languages (de, en, fr, es, it) live in
 * `libs/social/uhu/util/src/i18n/<lang>.json` under `uhu-topics`. Adding a topic means an item here AND a label there.
 *
 * Idempotent: a live `uhu-topics` list is left alone and only missing items are added (items already there keep
 * their position and any edit). Dry run by default.
 *
 * Run with:  node scripts/db/seed-uhu-topics.mjs            (dry run, prints the topics)
 *            node scripts/db/seed-uhu-topics.mjs --write    (writes to the live database)
 * Requires:  gcloud auth application-default login  (or GOOGLE_APPLICATION_CREDENTIALS) — for --write only.
 */
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const PROJECT_ID = 'bkaiser-org';
const SYSTEM_TENANT = 'system';
const LIST_NAME = 'uhu-topics';
const I18N = '@social/uhu/util';

/** [item name, icon from the `icons` set] */
export const TOPICS = [
  ['accounting', 'calculator'],
  ['invoices', 'invoice'],
  ['member-fees', 'people'],
  ['website', 'globe'],
  ['cms', 'document'],
  ['forms', 'form'],
  ['chat', 'chatbubbles'],
  ['calendar', 'calendar'],
  ['groups', 'group'],
  ['persons', 'persons'],
  ['app-installation', 'download'],
];

export function buildItem([name, icon]) {
  return { name, icon, color: '', abbreviation: '', state: 'active', price: 0, currency: 'CHF', periodicity: 'once' };
}

export function buildList() {
  return {
    name: LIST_NAME,
    tags: '',
    isArchived: false,
    tenants: [SYSTEM_TENANT],
    index: `n:${LIST_NAME}`,
    i18n: I18N,
    translateItems: true,
    notes: 'Themen von «Users help users» (Spec 1.188). Labels: libs/social/uhu/util/src/i18n.',
    items: TOPICS.map(buildItem),
    hasAbbreviation: false,
  };
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').slice(-3).join('/'));
if (isMain) {
  const WRITE = process.argv.includes('--write');
  console.log(`${LIST_NAME} (tenants: [${SYSTEM_TENANT}], i18n: ${I18N}) — ${TOPICS.length} topics:`);
  for (const [name, icon] of TOPICS) console.log(`  ${name.padEnd(18)} icon ${icon}   label ${I18N}.${LIST_NAME}.${name}.label`);

  if (!WRITE) {
    console.log('\ndry run — nothing read or written; re-run with --write to apply');
  } else {
    if (!getApps().length) initializeApp({ projectId: PROJECT_ID });
    const db = getFirestore();
    const snap = await db.collection('categories').where('name', '==', LIST_NAME).get();
    const live = snap.docs.filter((d) => !d.data().isArchived);
    if (live.length > 1) {
      console.log(`\nABORT: ${live.length} live lists named ${LIST_NAME} (${live.map((d) => d.id).join(', ')}) — resolve by hand`);
      process.exit(1);
    }
    if (live.length === 0) {
      const ref = await db.collection('categories').add(buildList());
      console.log(`\ncreated ${ref.id}`);
    } else {
      const doc = live[0];
      const have = new Set((doc.data().items ?? []).map((i) => i.name));
      const missing = TOPICS.filter(([name]) => !have.has(name));
      if (missing.length === 0) console.log(`\n= ${doc.id}: nothing to add`);
      else {
        await doc.ref.update({ items: [...(doc.data().items ?? []), ...missing.map(buildItem)] });
        console.log(`\n~ ${doc.id}: added ${missing.map(([n]) => n).join(', ')}`);
      }
    }
    console.log('done (written)');
  }
}
