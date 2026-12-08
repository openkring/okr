/**
 * ONE-TIME DATA SEED — the two prospect category lists of spec 1.209 §4.4 for ONE tenant:
 *   - `prospect_stage`  : new, contacted, demo, trial, customer, lost (fixed keys, this order)
 *   - `prospect_source` : website, reference, direct, manual, cold
 *
 * The labels are not stored here: both lists carry `i18n: '@business/prospect/util'` and
 * `translateItems: true`, so item `new` of `prospect_stage` resolves to
 * `@business/prospect/util.prospect_stage.new.label` (shipped in the lib's five `i18n/*.json`).
 * Without the lists the app falls back to the same defaults from code, so seeding is optional;
 * the lists only matter once a tenant wants to rename, reorder, re-colour or hide.
 *
 * IDEMPOTENT: a list that already exists for the tenant (non-archived, `tenants` contains it) is
 * left alone — never overwritten. The context-menu entries «Stufen bearbeiten» / «Herkunft
 * bearbeiten» are toolbar buttons in code (prospect-list.ts), so no `menuItems` rows are needed.
 *
 * Usage:
 *   node scripts/seed-prospect-categories.mjs <tenantId> --dry-run   # prints, reads only
 *   node scripts/seed-prospect-categories.mjs <tenantId> --apply     # performs the writes
 *
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const args = process.argv.slice(2);
const tenantId = args.find(a => !a.startsWith('--'));
const APPLY = args.includes('--apply') && !args.includes('--dry-run');

if (!tenantId || args.includes('--help')) {
  console.log('Usage: node scripts/seed-prospect-categories.mjs <tenantId> [--dry-run | --apply]\n  default: dry run, nothing is written.');
  process.exit(tenantId ? 0 : 1);
}

const I18N = '@business/prospect/util';

const STAGES = [
  ['new', 'bulb', 'dark'], ['contacted', 'chatbubbles', 'dark'], ['demo', 'play', 'primary'],
  ['trial', 'flask', 'primary'], ['customer', 'checkmark-circle', 'success'], ['lost', 'close-circle', 'medium'],
];
const SOURCES = [['website', 'globe'], ['reference', 'people'], ['direct', 'mail'], ['manual', 'edit'], ['cold', 'call']];

/** Mirrors `CategoryItemModel` / `CategoryListModel` (libs/shared/models); keep the two in step. */
const item = (name, icon, color) => ({ name, icon, color: color ?? '', abbreviation: '', state: 'active', price: 0, currency: '', periodicity: '' });

const LISTS = [
  { name: 'prospect_stage', notes: 'Stufen der Interessenten (feste Schlüssel; umbenennen, umordnen, ausblenden).', items: STAGES.map(([n, i, c]) => item(n, i, c)) },
  { name: 'prospect_source', notes: 'Herkunft der Interessenten (frei erweiterbar).', items: SOURCES.map(([n, i]) => item(n, i)) },
];

if (!getApps().length) initializeApp({ projectId: 'bkaiser-org' });
const db = getFirestore();

let created = 0;
for (const list of LISTS) {
  const snap = await db.collection('categories').where('name', '==', list.name).where('tenants', 'array-contains', tenantId).get();
  const existing = snap.docs.filter(d => d.data().isArchived !== true);
  if (existing.length > 0) {
    console.log(`${list.name}: exists for ${tenantId} (${existing.map(d => d.id).join(', ')}) — left alone`);
    continue;
  }
  created++;
  const doc = {
    name: list.name, tags: '', isArchived: false, tenants: [tenantId], index: `n:${list.name}`,
    i18n: I18N, translateItems: true, notes: list.notes, items: list.items, hasAbbreviation: false,
  };
  console.log(`${list.name}: would create for ${tenantId} with items ${list.items.map(i => i.name).join(', ')}`);
  if (APPLY) {
    const ref = await db.collection('categories').add(doc);
    console.log(`  written ${ref.id}`);
  }
}
console.log(APPLY ? `>>> WRITTEN — ${created} list(s) created.` : `>>> DRY RUN — would create ${created} list(s).`);
