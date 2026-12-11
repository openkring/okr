/**
 * ONE-OFF: employers from the UZH Alumni «who is who 2026» into tenant bka (2026-12-11).
 * Dry run by default; `--write` to apply. Never overwrites: new orgs use `create()` (fails if the okey exists).
 *
 *   node scripts/import-uzhai-orgs.mjs --orgs=<orgs.csv> --persons=<persons.csv> [--write]
 *
 * The CSVs (kept OUTSIDE the repo) are the transcription of the printed directory:
 *   orgs:    key,Name,line2,streetName,streetNumber,zipCode,City,Phone,Email,Web
 *   persons: …,employerKey,… — the employerKey refers to the orgs' key.
 *
 * 1. Rows with the same name are one company: they merge into one org (first row = canonical key);
 *    each row's address becomes a further work address of that org.
 * 2. Companies that already exist in Firestore (REUSE, checked by hand) are not created again: their
 *    okey is used, bka is added to tenants if missing, and only addresses the org does not have yet are added.
 * 3. Every other company becomes a new org with its CSV key as okey; type 'legalEntity', or 'authority'
 *    for universities and public administration (AUTHORITY).
 * 4. Addresses: addressUsage 'work'; line2 goes into addressValue2; the first address of each channel is
 *    the favorite (unless a reused org already has a favorite for that channel).
 * 5. With --write, the persons CSV is rewritten in place with every employerKey that changed (merge/reuse);
 *    a copy of the original is kept next to it as *.bak.csv.
 *
 * Never prints an email address or phone number. Requires gcloud application-default credentials.
 */
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';

const TENANT = 'bka';
const SOURCE_NOTE = 'Quelle: UZH Alumni who is who 2026';

/** CSV key → existing org okey (same company, checked by hand on 2026-12-11). */
const REUSE = {
  swisscom: 'aa2437pymm42ds8u7shw',          // Swisscom (Schweiz) AG
  ubs: 'fictu8oq84x4mmb06hbp',               // UBS AG
  adnovum: 'zhtz9a1udxiqg51on968',           // AdNovum Informatik AG (renamed Adnovum AG)
  ergon: 'ljki9wjh8kodizwboq5h',             // Ergon Informatik AG
  compass_security: 'jjsr3gqd1hf6grkjufaq',  // Compass Security AG
  avaloq: '982i7bwd1eivx8yqv42x',            // Avaloq Evolution AG
  netcetera: '83lzj5i5zhcf5z85msuk',         // Netcetera
  apple: 'mp1qxoc3m3rwn26h960f',             // Apple Inc.
  accenture: '4hqhmssft2tz1xq5odev',         // Accenture AG
  raiffeisen: 'lttQrrs4Rhe0lDsv1Gxw',        // Raiffeisen Schweiz Genossenschaft
  bkaiser: 'DIVsVOA0fXfrLDLY3m5y',           // bkaiser GmbH
  objeng: 'y43kvlcgo1dulk8kqki1',            // Object Engineering GmbH
  puzzle_itc: 'o8cs6sku09d759p2yg0j',        // Puzzle ITC GmbH
  zhaw_school: 'tYw5Mrd1vE33MZy618g9',       // ZHAW School of Management and Law
  six: 'idly19kgwtnfp0g4ugpj',               // SIX
  axa: 'Uepx7LAU8gbnOKo4Zctu',               // AXA Versicherungen AG
  rega: '55o42kj2s7wx28fqew2h',              // Rega
  coalist: '2vqlzjoy1b1julu2mmy8',           // Coalist Genossenschaft
  direktion_der: 'cwoawui87lj7x4tr9sya',     // Direktion der Justiz und des Inneren Kt ZH
  universitat_st: 'hAFrdVRrb4IWIrJQkrYn',    // Universität St. Gallen HSG
};

/** Universities and public administration → 'authority'. */
const AUTHORITY = new Set([
  'uzh', 'uzh_mels', 'eth', 'fhnw', 'aoyama', 'unilu', 'unibas', 'ost', 'th_nuernberg', 'hochschule_fur', 'hochschule_luzern',
  'zhaw_school', 'universitat_st', 'kanton_luzern', 'stadt_zuerich', 'ige', 'llv', 'datenschutzstelle_stadt', 'direktion_der',
  'eidgenossische_finanzmarktaufs', 'gemeinde_schongau', 'kantonale_verwaltung',
  'usz', 'pensionskasse_stadt', 'kantonsschule_baden', 'kantonsschule_uetikon',
]);

const ARGS = process.argv.slice(2);
const WRITE = ARGS.includes('--write');
const arg = (n) => ARGS.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const ORGS = arg('orgs');
const PERSONS = arg('persons');
if (!ORGS || !PERSONS) { console.error('usage: node scripts/import-uzhai-orgs.mjs --orgs=<csv> --persons=<csv> [--write]'); process.exit(1); }

function parseCsv(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
const toCsv = (rows) => rows.map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\n') + '\n';

const orgRows = parseCsv(readFileSync(ORGS, 'utf8')).slice(1).filter((r) => r[0])
  .map(([key, name, line2, streetName, streetNumber, zipCode, city, phone, email, web]) => ({ key, name: name.trim(), line2, streetName, streetNumber, zipCode, city, phone, email, web }));
const personRows = parseCsv(readFileSync(PERSONS, 'utf8'));
const EK = personRows[0].indexOf('employerKey');
if (EK < 0) throw new Error('persons CSV has no employerKey column');

initializeApp({ projectId: 'bkaiser-org' });
const db = getFirestore();

const addIdx = (idx, key, val) => (val ? `${idx}${idx ? ' ' : ''}${key}:${val}` : idx);
const digits = (s) => String(s ?? '').replace(/\D/g, '');
const lower = (s) => String(s ?? '').trim().toLowerCase();

// ── group rows by company: same name (case-insensitive) = same company ──────────────────
const groups = new Map();   // lower(name) → rows (CSV order; first = canonical)
for (const r of orgRows) (groups.get(lower(r.name)) ?? groups.set(lower(r.name), []).get(lower(r.name))).push(r);

const remap = {};           // CSV key → final okey (only where it changes)
const report = { created: [], reused: [], merged: [], addresses: 0, skippedDupAddresses: 0, authority: [], remappedPersons: 0 };
const ops = [];

function addressDoc(parentKey, ownerName, fields) {
  const a = {
    addressChannel: 'email', addressChannelLabel: '', addressUsage: 'work', addressUsageLabel: '',
    email: '', phone: '', iban: '', ssn: '', dob: '', dod: '', streetName: '', streetNumber: '', addressValue2: '',
    zipCode: '', city: '', countryCode: '', locationKey: '', validFrom: '', validTo: '', url: '',
    isFavorite: false, isCc: false, isValidated: false, isArchived: false, tags: '', notes: '',
    tenants: [TENANT], collectedBy: [TENANT], parentKey, ...fields,
  };
  const value = a.addressChannel === 'phone' ? a.phone.replace(/\s/g, '') : a.addressChannel === 'email' ? a.email
    : a.addressChannel === 'postal' ? `${a.streetName}${a.streetNumber}${a.countryCode}${a.zipCode}${a.city}` : a.url;
  a.index = `n:${value} p:${parentKey} o:${ownerName}`;
  return a;
}

/** The addresses of one CSV row, in channel order. */
function rowAddresses(r) {
  const out = [];
  if (r.streetName || r.zipCode || r.city || r.line2) {
    const m = r.zipCode.match(/^([A-Z]{2})-(.+)$/);
    out.push({ addressChannel: 'postal', streetName: r.streetName, streetNumber: r.streetNumber, addressValue2: r.line2,
      zipCode: m ? m[2] : r.zipCode, city: r.city, countryCode: m ? m[1] : 'CH' });
  }
  for (const ph of r.phone.split(',').map((s) => s.trim()).filter(Boolean)) out.push({ addressChannel: 'phone', phone: ph });
  for (const em of r.email.split(',').map((s) => s.trim()).filter(Boolean)) out.push({ addressChannel: 'email', email: em });
  for (const url of r.web.split(',').map((s) => s.trim()).filter(Boolean)) out.push({ addressChannel: 'web', url });
  return out;
}

const sameAddress = (v, f) => {
  if (v.addressChannel !== f.addressChannel) return false;
  if (f.addressChannel === 'email') return lower(v.email) === lower(f.email);
  if (f.addressChannel === 'phone') return digits(v.phone).replace(/^0041|^0/, '41') === digits(f.phone).replace(/^0041|^0/, '41');
  if (f.addressChannel === 'postal') return digits(v.zipCode) === digits(f.zipCode) && lower(v.streetName) === lower(f.streetName)
    && lower(v.streetNumber) === lower(f.streetNumber) && lower(v.addressValue2) === lower(f.addressValue2);
  return lower(v.url).replace(/\/$/, '') === lower(f.url).replace(/\/$/, '');
};

for (const rows of groups.values()) {
  const head = rows[0];
  const reuseKey = rows.map((r) => REUSE[r.key]).find(Boolean);
  const okey = reuseKey ?? head.key;
  for (const r of rows) if (r.key !== okey) remap[r.key] = okey;
  if (rows.length > 1) report.merged.push(`${head.name}: ${rows.map((r) => r.key).join(', ')} → ${okey}`);

  const ref = db.collection('orgs').doc(okey);
  const parentKey = `org.${okey}`;
  let live = [];
  if (reuseKey) {
    const snap = await ref.get();
    if (!snap.exists || snap.data().isArchived) throw new Error(`REUSE ${head.key} → ${reuseKey}: missing or archived`);
    const o = snap.data();
    if (!o.tenants.includes(TENANT)) ops.push((b) => b.update(ref, { tenants: [...o.tenants, TENANT] }));
    live = (await db.collection('addresses').where('parentKey', '==', parentKey).get()).docs.map((d) => d.data()).filter((v) => !v.isArchived);
    report.reused.push(`${rows.map((r) => r.key).join('+')} → ${okey} «${o.name}»`);
  } else {
    const type = rows.some((r) => AUTHORITY.has(r.key)) ? 'authority' : 'legalEntity';
    if (type === 'authority') report.authority.push(head.name);
    const doc = {
      name: head.name, type, dateOfFoundation: '', dateOfLiquidation: '', taxId: '', notes: SOURCE_NOTE, tags: '',
      bexioId: '', membershipCategoryKey: 'mcat', tenants: [TENANT], isArchived: false, favZipCode: '',
      index: addIdx(addIdx('', 'n', head.name), 'ot', type),
    };
    ops.push((b) => b.create(ref, doc));
    report.created.push(`${okey} «${head.name}»`);
  }

  const hasFav = new Set(live.filter((v) => v.isFavorite).map((v) => v.addressChannel));
  const added = [];
  for (const r of rows) for (const f of rowAddresses(r)) {
    if ([...live, ...added].some((v) => sameAddress(v, f))) { report.skippedDupAddresses++; continue; }
    const isFavorite = !hasFav.has(f.addressChannel);
    hasFav.add(f.addressChannel);
    const a = addressDoc(parentKey, head.name, { ...f, isFavorite });
    added.push(a);
    ops.push((b) => b.create(db.collection('addresses').doc(), a));
    report.addresses++;
  }
}

// ── employerKeys in the persons CSV ───────────────────────────────────────────────────────
const known = new Set([...orgRows.map((r) => r.key)]);
const dangling = [];
for (const p of personRows.slice(1)) {
  const k = p[EK];
  if (!k) continue;
  if (!known.has(k)) dangling.push(`${p[0]}, ${p[1]}: ${k}`);
  if (remap[k]) { p[EK] = remap[k]; report.remappedPersons++; }
}
if (dangling.length) throw new Error(`employerKeys without an org row: ${dangling.join('; ')}`);

console.log(JSON.stringify({ mode: WRITE ? 'WRITE' : 'DRY RUN', tenant: TENANT, csvRows: orgRows.length, companies: groups.size,
  ops: ops.length, remap, ...report }, null, 2));

if (WRITE) {
  for (let i = 0; i < ops.length; i += 400) {
    const b = db.batch();
    ops.slice(i, i + 400).forEach((op) => op(b));
    await b.commit();
  }
  console.log(`committed ${ops.length} operations`);
  copyFileSync(PERSONS, PERSONS.replace(/\.csv$/, '.bak.csv'));
  writeFileSync(PERSONS, toCsv(personRows));
  console.log(`rewrote employerKeys in ${PERSONS} (${report.remappedPersons} persons)`);
}
