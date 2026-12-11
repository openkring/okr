/**
 * ONE-OFF: persons of the UZH Alumni «who is who 2026» into tenant bka (2026-12-11).
 * Run after import-uzhai-orgs.mjs (the employerKeys must be org okeys). Dry run by default; `--write` to apply.
 * Never overwrites: existing persons only gain what they lack; new docs are written with `create()`.
 *
 *   node scripts/import-uzhai-persons.mjs --persons=<persons.csv> [--write]
 *
 * persons.csv (kept OUTSIDE the repo): LastName,FirstName,Gender,Title,yearOfGraduation,streetName,streetNumber,
 * zipCode,City,Phone,Email,employerKey,Function,Note — Phone/Email are ', '-separated values with a prefix
 * P: (private → usage home), M: (mobile → usage mobile) or B: (business → usage work).
 *
 * Per CSV row:
 * 1. Person: matched by exact first + last name (accents ignored) among the non-archived bka persons, or by
 *    ALIAS; otherwise created in bka. A matched person keeps every field; only an empty title is filled and
 *    the source note is appended to its notes.
 * 2. Addresses: postal (home), phones, emails; an address the person already has is skipped; the first
 *    address of each channel is the favorite unless the person already has one for that channel.
 * 3. Membership in UZH Alumni Informatik (UZHAI), dateOfEntry = 1 Jan of the graduation year.
 * 4. Workrel to Universität Zürich: type student, name = graduation title, validTo = 31 Dec of the graduation year.
 *    Only for rows with a graduation year (the others are not in the directory's graduation list).
 * 5. Workrel to the employer (employerKey): type employee, name = label = function.
 * Existing memberships / workrels between the same person and org are never duplicated.
 *
 * Never prints an email address or phone number. Requires gcloud application-default credentials.
 */
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { readFileSync } from 'node:fs';

const TENANT = 'bka';
const UZHAI = '7kn7i11rgrtzd8n7dmxk';   // UZH Alumni Informatik (UZHAI)
const UZH = 'uzh';                       // Universität Zürich (created by import-uzhai-orgs.mjs)
const SOURCE_NOTE = 'Quelle: UZH Alumni who is who 2026';

/**
 * CSV row → existing person okey, where the name alone does not decide (checked by hand).
 * Key: `${LastName}|${FirstName}|${yearOfGraduation}`; value '' = always create a new person.
 */
const ALIAS = {
  'Zurfluh|Urs E.|': 'vnhrfolatwg926tp1q50',   // = Urs Zurfluh
  'Huber|Urs|1990': '3oji50s324ptvkx0qyh4',     // The Corporate Finance Group, same email domain
  'Huber|Urs|2006': '',
  'Kobler|Adrian|2017': 'fymmh5eqrbrygn3lichv', // Bern area
  'Kobler|Adrian|1993': '',
  // common names whose bka namesake looks like someone else
  'Steiner|Urs|2003': '',
  'Müller|Alex|2006': '',
  'Müller|Samuel|2006': '',
  'Müller|Stefan|2004': '',
};

const ARGS = process.argv.slice(2);
const WRITE = ARGS.includes('--write');
const PERSONS = ARGS.find((a) => a.startsWith('--persons='))?.slice(10);
if (!PERSONS) { console.error('usage: node scripts/import-uzhai-persons.mjs --persons=<csv> [--write]'); process.exit(1); }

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
const [head, ...body] = parseCsv(readFileSync(PERSONS, 'utf8'));
const csv = body.filter((r) => r.length > 1).map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])));

initializeApp({ projectId: 'bkaiser-org' });
const db = getFirestore();

const addIdx = (idx, key, val) => (val ? `${idx}${idx ? ' ' : ''}${key}:${val}` : idx);
const fold = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const lower = (s) => String(s ?? '').trim().toLowerCase();
const phoneKey = (s) => String(s ?? '').replace(/\D/g, '').replace(/^00/, '').replace(/^0/, '41');
const USAGE = { P: 'home', M: 'mobile', B: 'work' };
const values = (s) => s.split(',').map((v) => v.trim()).filter(Boolean).map((v) => {
  const m = v.match(/^([PMB]):\s*(.+)$/); return m ? { usage: USAGE[m[1]], value: m[2] } : { usage: 'home', value: v };
});

// ── reference data ──────────────────────────────────────────────────────────────────────
const orgDoc = async (k) => { const s = await db.collection('orgs').doc(k).get(); if (!s.exists || s.data().isArchived) throw new Error(`org ${k} missing`); return { key: k, ...s.data() }; };
const uzhai = await orgDoc(UZHAI);
const uzh = await orgDoc(UZH);
const employerKeys = [...new Set(csv.map((r) => r.employerKey).filter(Boolean))];
const employers = new Map();
for (const s of await db.getAll(...employerKeys.map((k) => db.collection('orgs').doc(k)))) {
  if (!s.exists || s.data().isArchived) throw new Error(`employerKey ${s.id}: no such org — run import-uzhai-orgs.mjs first`);
  employers.set(s.id, { key: s.id, ...s.data() });
}
const bkaPersons = (await db.collection('persons').where('tenants', 'array-contains', TENANT).get()).docs
  .filter((d) => !d.data().isArchived);
const byName = new Map();
for (const d of bkaPersons) {
  const k = `${fold(d.data().lastName)}|${fold(d.data().firstName)}`;
  (byName.get(k) ?? byName.set(k, []).get(k)).push(d);
}

// ── plan ──────────────────────────────────────────────────────────────────────────────
const report = { created: 0, matched: [], noEvidence: [], ambiguous: [], titleFilled: 0, addresses: 0, skippedAddresses: 0,
  memberships: 0, uzhWorkrels: 0, employerWorkrels: 0, skippedRels: 0 };
const ops = [];
const claimed = new Map();   // person okey → CSV row label (a person is matched by one row only)

function addressDoc(parentKey, ownerName, fields) {
  const a = {
    addressChannel: 'email', addressChannelLabel: '', addressUsage: 'home', addressUsageLabel: '',
    email: '', phone: '', iban: '', ssn: '', dob: '', dod: '', streetName: '', streetNumber: '', addressValue2: '',
    zipCode: '', city: '', countryCode: '', locationKey: '', validFrom: '', validTo: '', url: '',
    isFavorite: false, isCc: false, isValidated: false, isArchived: false, tags: '', notes: '',
    tenants: [TENANT], collectedBy: [TENANT], parentKey, ...fields,
  };
  const value = a.addressChannel === 'phone' ? a.phone.replace(/\s/g, '') : a.addressChannel === 'email' ? a.email
    : `${a.streetName}${a.streetNumber}${a.countryCode}${a.zipCode}${a.city}`;
  a.index = `n:${value} p:${parentKey} o:${ownerName}`;
  return a;
}
const sameAddress = (v, f) => {
  if (v.addressChannel !== f.addressChannel) return false;
  if (f.addressChannel === 'email') return lower(v.email) === lower(f.email);
  if (f.addressChannel === 'phone') return phoneKey(v.phone) === phoneKey(f.phone);
  return String(v.zipCode ?? '').replace(/\D/g, '') === String(f.zipCode).replace(/\D/g, '') && lower(v.streetName) === lower(f.streetName)
    && lower(v.streetNumber) === lower(f.streetNumber);
};

for (const r of csv) {
  const label = `${r.LastName}, ${r.FirstName}${r.yearOfGraduation ? ` (${r.yearOfGraduation})` : ''}`;
  const aliasKey = `${r.LastName}|${r.FirstName}|${r.yearOfGraduation}`;
  let hit;
  if (aliasKey in ALIAS) {
    if (ALIAS[aliasKey]) {
      hit = bkaPersons.find((d) => d.id === ALIAS[aliasKey]);
      if (!hit) throw new Error(`${label}: alias ${ALIAS[aliasKey]} not a live bka person`);
    }
  } else {
    const hits = byName.get(`${fold(r.LastName)}|${fold(r.FirstName)}`) ?? [];
    if (hits.length > 1) { report.ambiguous.push(`${label}: ${hits.length} bka persons — ${hits.map((d) => d.id).join(', ')}`); continue; }
    hit = hits[0];
  }
  if (hit && claimed.has(hit.id)) { report.ambiguous.push(`${label}: ${hit.id} is also matched by ${claimed.get(hit.id)} — add ALIAS entries`); continue; }

  let key, live = [];
  const gender = r.Gender || 'male';
  if (hit) {
    key = hit.id; claimed.set(key, label);
    const p = hit.data();
    const patch = {};
    if (r.Title && !p.title) { patch.title = r.Title; report.titleFilled++; }
    if (!(p.notes ?? '').includes(SOURCE_NOTE)) patch.notes = p.notes ? `${p.notes}\n${SOURCE_NOTE}` : SOURCE_NOTE;
    ops.push((b) => b.update(hit.ref, patch));
    live = (await db.collection('addresses').where('parentKey', '==', `person.${key}`).get()).docs.map((d) => d.data()).filter((v) => !v.isArchived);
    report.matched.push(`${label} → ${key}`);
  } else {
    const ref = db.collection('persons').doc();
    key = ref.id;
    const notes = [r.Note, SOURCE_NOTE].filter(Boolean).join('\n');
    const doc = {
      firstName: r.FirstName, lastName: r.LastName, gender, tenants: [TENANT], isArchived: false, tags: '', notes,
      isDeceased: false, deathYear: '', accountTenants: [], isSystem: false, favZipCode: '', bexioId: '',
      usageImages: 0, usageDateOfBirth: 1, usagePostalAddress: 1, usageEmail: 1, usagePhone: 1, usageName: 1,
      index: addIdx(addIdx('', 'n', r.LastName), 'fn', r.FirstName),
    };
    if (r.Title) doc.title = r.Title;
    ops.push((b) => b.create(ref, doc));
    report.created++;
  }
  const parentKey = `person.${key}`;
  const ownerName = `${r.FirstName} ${r.LastName}`;

  // addresses
  const wanted = [];
  if (r.streetName || r.zipCode) {
    const m = r.zipCode.match(/^([A-Z]{2})-(.+)$/);
    wanted.push({ addressChannel: 'postal', addressUsage: 'home', streetName: r.streetName, streetNumber: r.streetNumber,
      zipCode: m ? m[2] : r.zipCode, city: r.City, countryCode: m ? m[1] : 'CH' });
  }
  for (const v of values(r.Phone)) wanted.push({ addressChannel: 'phone', addressUsage: v.usage, phone: v.value });
  for (const v of values(r.Email)) wanted.push({ addressChannel: 'email', addressUsage: v.usage, email: v.value });
  if (hit) {
    const overlap = wanted.some((f) => f.addressChannel !== 'postal' && live.some((v) => sameAddress(v, f)));
    if (!overlap && live.some((v) => v.addressChannel !== 'postal')) report.noEvidence.push(`${label} → ${key}`);
  }
  const hasFav = new Set(live.filter((v) => v.isFavorite).map((v) => v.addressChannel));
  const added = [];
  for (const f of wanted) {
    if ([...live, ...added].some((v) => sameAddress(v, f))) { report.skippedAddresses++; continue; }
    const a = addressDoc(parentKey, ownerName, { ...f, isFavorite: !hasFav.has(f.addressChannel) });
    hasFav.add(f.addressChannel);
    added.push(a);
    ops.push((b) => b.create(db.collection('addresses').doc(), a));
    report.addresses++;
  }

  // relations — never twice between the same person and org
  const subjectType = hit ? (hit.data().gender ?? gender) : gender;
  const firstName = hit ? hit.data().firstName : r.FirstName;
  const lastName = hit ? hit.data().lastName : r.LastName;
  const existing = async (col, subjField, objField, objKey) =>
    hit ? (await db.collection(col).where(subjField, '==', key).where(objField, '==', objKey).get()).docs.some((d) => !d.data().isArchived) : false;

  if (await existing('memberships', 'memberKey', 'orgKey', UZHAI)) report.skippedRels++;
  else {
    const m = {
      tenants: [TENANT], isArchived: false, tags: '', notes: '',
      memberKey: key, memberName1: firstName, memberName2: lastName, memberModelType: 'person', memberType: subjectType,
      memberNickName: '', memberAbbreviation: '', memberBirthYear: '', memberIsDeceased: false, memberDeathYear: '',
      memberZipCode: r.zipCode, memberBexioId: '', memberId: '',
      orgKey: UZHAI, orgName: uzhai.name, orgModelType: 'org',
      dateOfEntry: r.yearOfGraduation ? `${r.yearOfGraduation}0101` : '', dateOfExit: '', category: 'active', state: 'active', orgFunction: '',
      order: 1, relLog: r.yearOfGraduation ? `${r.yearOfGraduation}0101:active` : '', relIsLast: true, rebate: 0, rebateReason: 'none', isOptedOut: false,
    };
    m.index = addIdx(addIdx(addIdx(addIdx('', 'mn', `${firstName} ${lastName}`), 'mk', key), 'ok', UZHAI), 'on', uzhai.name);
    ops.push((b) => b.create(db.collection('memberships').doc(), m));
    report.memberships++;
  }

  const workrel = (org, type, name, validTo) => {
    const w = {
      tenants: [TENANT], isArchived: false, name, tags: '', notes: '',
      subjectKey: key, subjectName1: lastName, subjectName2: firstName, subjectModelType: 'person', subjectType,
      objectKey: org.key, objectName: org.name, objectType: org.type,
      type, label: name, validFrom: '', validTo, price: 0, currency: 'CHF', periodicity: 'hourly', order: 1, state: 'active',
    };
    w.index = addIdx(addIdx(addIdx(addIdx('', 'sk', key), 'sn', `${lastName} ${firstName}`), 'ok', org.key), 'on', org.name);
    ops.push((b) => b.create(db.collection('workrels').doc(), w));
  };
  if (r.yearOfGraduation) {
    if (await existing('workrels', 'subjectKey', 'objectKey', UZH)) report.skippedRels++;
    else { workrel(uzh, 'student', r.Title, `${r.yearOfGraduation}1231`); report.uzhWorkrels++; }
  }
  if (r.employerKey && r.employerKey !== UZH) {
    if (await existing('workrels', 'subjectKey', 'objectKey', r.employerKey)) report.skippedRels++;
    else { workrel(employers.get(r.employerKey), 'employee', r.Function, ''); report.employerWorkrels++; }
  } else if (r.employerKey === UZH) {
    workrel(uzh, 'employee', r.Function, ''); report.employerWorkrels++;
  }
}

console.log(JSON.stringify({ mode: WRITE ? 'WRITE' : 'DRY RUN', tenant: TENANT, rows: csv.length, ops: ops.length, ...report,
  matched: report.matched.length, matchedList: report.matched }, null, 2));
if (report.ambiguous.length) { console.error('ambiguous rows — resolve with ALIAS before --write'); if (WRITE) process.exit(1); }

if (WRITE) {
  for (let i = 0; i < ops.length; i += 400) {
    const b = db.batch();
    ops.slice(i, i + 400).forEach((op) => op(b));
    await b.commit();
  }
  console.log(`committed ${ops.length} operations`);
}
