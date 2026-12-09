/**
 * «Energiekosten» — Buchhaltung › Statistiken › Energiekosten (a CMS content page, treasurer only).
 *
 * Writes the page `pages/accounting-energy-costs_<tid>` with four sections (cost chart, cost table, price chart,
 * price table) and the menu rows (the tenant's own `accounting-menu` gets the sub `accounting-statistics` after
 * «Berichte», holding the row `accounting-energy-costs`). Logic and the data rules: energy-costs.logic.mjs.
 *
 * The two TABLE sections are the data store: a run reads them back, recomputes the ledger part (gas, Heizöl and
 * Treibstoff from the posted lines on 6400 / 6410) for every year, and keeps the invoice figures of the earlier
 * years. Only completed calendar years are shown.
 *
 * YEARLY UPDATE (each January, once the utility's year-end invoice for the past year is booked):
 *   read page 2 of the Gemeindewerke year-end invoice (Strom = Energie + Netznutzung + Abgaben, Wasser = Wasser +
 *   Abwasser, inkl. MwSt) and the gas invoices of the year (kWh, CHF; an invoice counts for the year of its
 *   period's midpoint), then:
 *     node scripts/energy-costs.mjs --tenant scs --books scs \
 *       --add year=2026,stromKwh=…,stromChf=…,wasserM3=…,wasserChf=…,gasKwh=…,gasRp=…
 *   check the dry run, then repeat with --apply. Without --add, a run only refreshes the ledger part.
 *
 * Usage:
 *   node scripts/energy-costs.mjs --tenant scs --books scs [--add …]… [--adds-file f.json] [--apply] [--allow-unreleased-labels]
 *   --adds-file: a JSON array of add objects ({ year, stromKwh, … }), used for the first seeding.
 *
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { readFileSync } from 'node:fs';

import { assertMenuLabelsLive, menuLabelsOf } from './lib/menu-labels.mjs';
import { COST_HEADER, MENU, PAGE_ID, PRICE_HEADER, SECTION_IDS, ledgerByYear, mergeYears, pageDoc, parseAdd, planMenu, readTables, sectionDocs } from './energy-costs.logic.mjs';

const args = process.argv.slice(2);
const opt = name => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const tid = opt('--tenant');
const books = opt('--books');
const apply = args.includes('--apply');
if (!tid || !books) {
  console.error('Usage: node scripts/energy-costs.mjs --tenant <tid> --books <accountingTenantId> [--add …] [--adds-file f.json] [--apply]');
  process.exit(1);
}
let adds;
try {
  adds = args.flatMap((a, i) => (a === '--add' ? [parseAdd(args[i + 1] ?? '')] : []));
  const file = opt('--adds-file');
  if (file) adds.unshift(...JSON.parse(readFileSync(file, 'utf8')));
} catch (e) {
  console.error(e.message);
  process.exit(1);
}

if (!getApps().length) initializeApp({ projectId: 'bkaiser-org' });
const db = getFirestore();
console.log(apply ? 'APPLY MODE\n' : 'DRY RUN (no writes) — pass --apply to write.\n');

// ── read: the two accounts, their lines, the bookings of those lines ──
const accounts = await db.collection('accounts').where('accountingTenantId', '==', books).where('id', 'in', ['6400', '6410']).get();
const accountKey = id => accounts.docs.find(d => d.get('id') === id)?.id;
const account6400 = accountKey('6400');
const account6410 = accountKey('6410');
if (!account6400 && !account6410) {
  console.error(`books ${books}: neither account 6400 nor 6410 exists`);
  process.exit(1);
}
const lines = [];
for (const key of [account6400, account6410].filter(Boolean)) {
  const snap = await db.collection('booking-lines').where('accountingTenantId', '==', books).where('accountKey', '==', key).get();
  lines.push(...snap.docs.map(d => d.data()));
}
const bookingKeys = [...new Set(lines.map(l => l.bookingKey))];
const bookingsByKey = new Map();
for (let i = 0; i < bookingKeys.length; i += 200) {
  const snaps = await db.getAll(...bookingKeys.slice(i, i + 200).map(k => db.collection('bookings').doc(k)));
  for (const s of snaps) if (s.exists && (s.get('tenants') ?? []).includes(tid)) bookingsByKey.set(s.id, s.data());
}
console.log(`ledger  ${lines.length} lines on 6400/6410, ${bookingsByKey.size} bookings`);

// ── read: the stored tables, the page, the menu ──
const ids = SECTION_IDS(tid);
const sectionSnaps = await db.getAll(...Object.values(ids).map(id => db.collection('sections').doc(id)));
const stored = new Map(sectionSnaps.filter(s => s.exists).map(s => [s.id, s.data()]));
const costTable = stored.get(ids.costTable);
const priceTable = stored.get(ids.priceTable);
for (const [t, header] of [
  [costTable, COST_HEADER],
  [priceTable, PRICE_HEADER],
]) {
  if (t && JSON.stringify(t.properties?.data?.header) !== JSON.stringify(header)) {
    console.error(`sections ${t.name}: the table header was changed by hand; its rows cannot be read back. Restore the header:\n  ${JSON.stringify(header)}`);
    process.exit(1);
  }
}
const pageSnap = await db.collection('pages').doc(PAGE_ID(tid)).get();
const menuSnap = await db.collection('menuItems').where('name', 'in', [MENU.parent, MENU.sub, MENU.row]).get();
const menuDocs = menuSnap.docs.map(s => ({ id: s.id, ...s.data() })).filter(d => !d.isArchived);

// ── plan ──
const lastYear = new Date().getFullYear() - 1;
const records = mergeYears({
  stored: readTables(costTable, priceTable),
  ledger: ledgerByYear(lines, bookingsByKey, { account6400, account6410 }),
  adds,
  lastYear,
});
const docs = sectionDocs(tid, records, lastYear);

console.log(`\n── years ${records[0]?.year}–${lastYear} ──`);
console.log(COST_HEADER.join(' | '));
for (const r of records) console.log([r.year, ...['strom', 'gas', 'wasser', 'oel', 'treibstoff'].map(t => r.cost[t] ?? '–')].join(' | '));
console.log('\nprices');
for (const r of records) console.log(r.year, JSON.stringify(r.price), 'qty', JSON.stringify(r.qty));

console.log('\n── page + sections ──');
for (const id of Object.values(ids)) console.log(`[${stored.has(id) ? 'UPDATE' : 'CREATE'}] sections/${id} «${docs[id].title}»`);
console.log(`[${pageSnap.exists ? 'SKIP' : 'CREATE'}] pages/${PAGE_ID(tid)}`);

const menuPlan = planMenu(tid, menuDocs);
console.log('\n── menu ──');
for (const p of menuPlan) console.log(`[${p.create ? 'CREATE' : p.set ? 'UPDATE' : 'SKIP'}] menuItems/${p.id} — ${p.reason}${p.set ? ` ${JSON.stringify(p.set)}` : ''}`);
const created = menuPlan.filter(p => p.create).map(p => p.create);
if (created.length) await assertMenuLabelsLive(menuLabelsOf(created), [tid], { apply });

if (!apply) process.exit(0);

// ── apply ──
const now = new Date().toISOString();
for (const [id, doc] of Object.entries(docs)) {
  // a re-run rewrites the generated content; title, intro and colours an editor changed stay
  const prior = stored.get(id);
  const keep = prior ? { title: prior.title, intro: prior.intro, introPosition: prior.introPosition, color: prior.color, colSize: prior.colSize, state: prior.state } : {};
  await db
    .collection('sections')
    .doc(id)
    .set({ ...doc, ...keep, properties: doc.properties, updatedAt: now });
  console.log(`wrote sections/${id}`);
}
if (!pageSnap.exists) {
  await db.collection('pages').doc(PAGE_ID(tid)).create(pageDoc(tid));
  console.log(`wrote pages/${PAGE_ID(tid)}`);
}
for (const p of menuPlan) {
  if (!p.create && !p.set) continue;
  const ok = await db.runTransaction(async tx => {
    const ref = db.collection('menuItems').doc(p.id);
    const snap = await tx.get(ref);
    if (p.create) {
      if (snap.exists) return false;
      tx.create(ref, p.create);
    } else {
      const live = snap.data() ?? {};
      if (Object.entries(p.expect).some(([k, v]) => JSON.stringify(live[k]) !== JSON.stringify(v))) return false;
      tx.update(ref, p.set);
    }
    return true;
  });
  if (!ok) {
    console.error(`[CHANGED] menuItems/${p.id} — the live doc moved; nothing written there, re-run the dry run.`);
    process.exit(2);
  }
  console.log(`wrote menuItems/${p.id}`);
}
console.log('\nDone. A re-run without --apply shows SKIP for the menu and UPDATE for the four sections (they are regenerated).');
