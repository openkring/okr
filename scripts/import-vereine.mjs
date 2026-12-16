#!/usr/bin/env node
/**
 * ONE-OFF: local associations (Vereine) and their contact persons into tenant bka (2026-12-16).
 * Dry run by default; `--write` to apply. Safe to run again: whatever is already there is skipped.
 *
 *   node scripts/import-vereine.mjs --orgs=<a.csv>[,<b.csv>] --persons=<a.csv>[,<b.csv>] [--write]
 *
 * CSVs (kept OUTSIDE the repo, they hold personal data):
 *   orgs:    key,name,type,phone1,phone2,email,url[,tags]   (tags comma-separated, quoted)
 *   persons: personKey,vereinKey,firstName,lastName,function,phone1,phone2,email
 *
 * - `key` / `personKey` are the Firestore okeys. A missing document is created; an existing one keeps all its
 *   fields, except that an org the CSV calls a `party` gets that type (it did not exist before) and that
 *   missing tags are appended. Any other type difference is only reported: Firestore wins.
 * - The same key in two files is one org / person; their contact data and tags are united.
 * - Addresses: one row per phone, email and website. Compared with the rows bka can see only: a row that
 *   just another tenant holds is entered for bka too, and onAddressChange merges the two (spec 1.193).
 * - Relation: membership for an `association` or `party`, workrel for a `legalEntity` or `authority`.
 *   Never a second one between the same person and org. The function goes into orgFunction / name + label.
 * - Gender of a new person: only from a gendered function (Präsident / Präsidentin), otherwise `other`.
 *
 * Never prints an email address or phone number. Requires gcloud application-default credentials.
 */
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { readFileSync } from 'node:fs';
import { toTagKeys } from './org-tags.mjs';

const TENANT = 'bka';
const SOURCE_NOTE = 'Quelle: Vereinsliste der Gemeinde, Dezember 2026';
const TYPES = ['association', 'legalEntity', 'authority', 'party'];
const MEMBERSHIP_TYPES = ['association', 'party'];

const ARGS = process.argv.slice(2);
const WRITE = ARGS.includes('--write');
const files = (n) => ARGS.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3).split(',').filter(Boolean) ?? [];
if (!files('orgs').length || !files('persons').length) {
  console.error('usage: node scripts/import-vereine.mjs --orgs=<csv,…> --persons=<csv,…> [--write]');
  process.exit(1);
}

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
const readCsv = (file) => {
  const [head, ...body] = parseCsv(readFileSync(file, 'utf8'));
  return body.filter((r) => r.length > 1).map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])));
};
const group = (rows, field) => {
  const m = new Map();
  for (const r of rows) (m.get(r[field]) ?? m.set(r[field], []).get(r[field])).push(r);
  return m;
};
const orgGroups = group(files('orgs').flatMap(readCsv), 'key');
const personGroups = group(files('persons').flatMap(readCsv), 'personKey');

for (const [key, rows] of orgGroups) {
  if (!key || !rows[0].name) throw new Error(`org without key or name: ${JSON.stringify(rows[0].name)}`);
  if (!TYPES.includes(rows[0].type) || rows.some((r) => r.type !== rows[0].type)) throw new Error(`org ${key}: bad or differing type`);
}
for (const [key, rows] of personGroups) {
  if (!key) throw new Error('person without key');
  if (rows.some((r) => r.firstName !== rows[0].firstName || r.lastName !== rows[0].lastName)) throw new Error(`person ${key}: differing names`);
  for (const r of rows) if (!orgGroups.has(r.vereinKey)) throw new Error(`person ${key}: no org ${r.vereinKey} in the CSVs`);
}

initializeApp({ projectId: 'bkaiser-org' });
const db = getFirestore();

const addIdx = (idx, key, val) => (val ? `${idx}${idx ? ' ' : ''}${key}:${val}` : idx);
const fold = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const lower = (s) => String(s ?? '').trim().toLowerCase();
const phoneKey = (s) => String(s ?? '').replace(/\D/g, '').replace(/^00/, '').replace(/^0/, '41');
const urlKey = (s) => lower(s).replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/$/, '');
const genderOf = (fn) => (/(in|liche)$/.test(fn) ? 'female' : /^((Co-)?Präsident|Dirigent|Geschäftsführer|Pastor)$/.test(fn) ? 'male' : 'other');

const ops = [];
const report = { orgsCreated: 0, orgsExisting: [], typeChanged: [], typeKept: [], tagged: {}, tagsAppended: [], personsCreated: 0, personsExisting: 0, genderOther: 0, incompleteNames: [],
  namesakes: [], addresses: 0, addressesSkipped: 0, memberships: 0, workrels: [], relationsSkipped: [] };

/** Reads the documents of these keys; an existing one must be live and belong to TENANT. */
async function load(col, keys) {
  const out = new Map();
  for (const s of await db.getAll(...keys.map((k) => db.collection(col).doc(k)))) {
    if (!s.exists) continue;
    if (s.data().isArchived || !s.data().tenants?.includes(TENANT)) throw new Error(`${col}/${s.id} exists but is archived or not in ${TENANT}`);
    out.set(s.id, s.data());
  }
  return out;
}
const orgs = await load('orgs', [...orgGroups.keys()]);
const persons = await load('persons', [...personGroups.keys()]);
const bkaPersons = (await db.collection('persons').where('tenants', 'array-contains', TENANT).get()).docs.filter((d) => !d.data().isArchived);

const sameAddress = (v, f) => v.addressChannel === f.addressChannel && (
  f.addressChannel === 'email' ? lower(v.email) === lower(f.email)
    : f.addressChannel === 'phone' ? phoneKey(v.phone) === phoneKey(f.phone) : urlKey(v.url) === urlKey(f.url));

async function planAddresses(parentKey, ownerName, rows, exists, usageOf) {
  const live = exists ? (await db.collection('addresses').where('parentKey', '==', parentKey).get()).docs.map((d) => d.data()).filter((v) => !v.isArchived) : [];
  const known = live.filter((v) => v.tenants?.includes(TENANT));
  const hasFav = new Set(live.filter((v) => v.isFavorite).map((v) => v.addressChannel));
  for (const r of rows) {
    const wanted = [
      ...[r.phone1, r.phone2].filter(Boolean).map((phone) => ({ addressChannel: 'phone', phone })),
      ...(r.email ? [{ addressChannel: 'email', email: r.email }] : []),
      ...(r.url ? [{ addressChannel: 'web', url: r.url }] : []),
    ];
    for (const f of wanted) {
      if (known.some((v) => sameAddress(v, f))) { report.addressesSkipped++; continue; }
      const a = {
        addressChannel: '', addressChannelLabel: '', addressUsage: usageOf(f), addressUsageLabel: '',
        email: '', phone: '', iban: '', ssn: '', dob: '', dod: '', streetName: '', streetNumber: '', addressValue2: '',
        zipCode: '', city: '', countryCode: '', locationKey: '', validFrom: '', validTo: '', url: '',
        isFavorite: !hasFav.has(f.addressChannel), isCc: false, isValidated: false, isArchived: false, tags: '', notes: '',
        tenants: [TENANT], collectedBy: [TENANT], parentKey, ...f,
      };
      a.index = `n:${a.phone.replace(/\s/g, '') || a.email || a.url} p:${parentKey} o:${ownerName}`;
      hasFav.add(f.addressChannel);
      known.push(a);
      ops.push((b) => b.create(db.collection('addresses').doc(), a));
      report.addresses++;
    }
  }
}

// ── orgs ────────────────────────────────────────────────────────────────────────────────
for (const [key, rows] of orgGroups) {
  const { name, type } = rows[0];
  const tags = [...new Set(rows.flatMap((r) => toTagKeys(r.tags)))];
  for (const t of tags) report.tagged[t] = (report.tagged[t] ?? 0) + 1;
  const ref = db.collection('orgs').doc(key);
  const existing = orgs.get(key);
  if (existing) {
    report.orgsExisting.push(`${key} «${existing.name}»`);
    if (type === 'party' && existing.type !== 'party') {
      const index = String(existing.index ?? '').replace(/ot:\S+/, 'ot:party');
      ops.push((b) => b.update(ref, { type, index }));
      existing.type = type;
      report.typeChanged.push(`${existing.name} → party (tenants ${existing.tenants.join(', ')})`);
    } else if (existing.type !== type) report.typeKept.push(`${existing.name}: ${existing.type} (CSV: ${type})`);
    const current = toTagKeys(existing.tags);
    const missing = tags.filter((t) => !current.includes(t));
    if (missing.length) {
      ops.push((b) => b.update(ref, { tags: [...current, ...missing].join(',') }));
      report.tagsAppended.push(`${existing.name}: ${missing.join(', ')}`);
    }
  } else {
    const doc = {
      name, type, dateOfFoundation: '', dateOfLiquidation: '', taxId: '', notes: SOURCE_NOTE, tags: tags.join(','),
      bexioId: '', membershipCategoryKey: 'mcat', tenants: [TENANT], isArchived: false, favZipCode: '',
      index: addIdx(addIdx('', 'n', name), 'ot', type),
    };
    orgs.set(key, doc);
    ops.push((b) => b.create(ref, doc));
    report.orgsCreated++;
  }
  await planAddresses(`org.${key}`, orgs.get(key).name, rows, !!existing, () => 'work');
}

// ── persons and their relations ─────────────────────────────────────────────────────────
for (const [key, rows] of personGroups) {
  const { firstName, lastName } = rows[0];
  const existing = persons.get(key);
  let person = existing;
  if (existing) report.personsExisting++;
  else {
    const gender = rows.map((r) => genderOf(r.function)).find((g) => g !== 'other') ?? 'other';
    if (gender === 'other') report.genderOther++;
    if (!firstName || !lastName) report.incompleteNames.push(firstName || lastName);
    else for (const d of bkaPersons) if (fold(d.data().lastName) === fold(lastName) && fold(d.data().firstName) === fold(firstName)) report.namesakes.push(`${key} ≟ ${d.id}`);
    person = {
      firstName, lastName, gender, tenants: [TENANT], isArchived: false, tags: '', notes: SOURCE_NOTE,
      isDeceased: false, deathYear: '', accountTenants: [], isSystem: false, favZipCode: '', bexioId: '',
      usageImages: 0, usageDateOfBirth: 1, usagePostalAddress: 1, usageEmail: 1, usagePhone: 1, usageName: 1,
      index: addIdx(addIdx('', 'n', lastName), 'fn', firstName),
    };
    const doc = person;
    ops.push((b) => b.create(db.collection('persons').doc(key), doc));
    report.personsCreated++;
  }
  const fullName = `${person.firstName} ${person.lastName}`.trim();
  await planAddresses(`person.${key}`, fullName, rows, !!existing, (f) => (f.phone && /^417[5-9]/.test(phoneKey(f.phone)) ? 'mobile' : 'home'));

  for (const r of rows) {
    const org = orgs.get(r.vereinKey);
    const isMembership = MEMBERSHIP_TYPES.includes(org.type);
    const col = isMembership ? 'memberships' : 'workrels';
    // look in both: the org type may have changed since the relation was created
    const found = (await Promise.all([
      db.collection('memberships').where('memberKey', '==', key).where('orgKey', '==', r.vereinKey).get(),
      db.collection('workrels').where('subjectKey', '==', key).where('objectKey', '==', r.vereinKey).get(),
    ])).flatMap((s) => s.docs)
      .filter((d) => !d.data().isArchived && d.data().tenants?.includes(TENANT));
    if (found.length) { report.relationsSkipped.push(`${fullName} – ${org.name}`); continue; }
    let doc;
    if (isMembership) {
      doc = {
        tenants: [TENANT], isArchived: false, tags: '', notes: '',
        memberKey: key, memberName1: person.firstName, memberName2: person.lastName, memberModelType: 'person', memberType: person.gender,
        memberNickName: person.nickname ?? '', memberAbbreviation: '', memberBirthYear: '', memberIsDeceased: person.isDeceased ?? false,
        memberDeathYear: person.deathYear ?? '', memberZipCode: person.favZipCode ?? '', memberBexioId: person.bexioId ?? '', memberId: '',
        orgKey: r.vereinKey, orgName: org.name, orgModelType: 'org',
        dateOfEntry: '', dateOfExit: '', category: 'active', state: 'active', orgFunction: r.function,
        order: 1, relLog: '', relIsLast: true, rebate: 0, rebateReason: 'none', isOptedOut: false,
        index: addIdx(addIdx(addIdx(addIdx(addIdx('', 'mn', fullName), 'mk', key), 'ok', r.vereinKey), 'on', org.name), 'nn', person.nickname ?? ''),
      };
      report.memberships++;
    } else {
      doc = {
        tenants: [TENANT], isArchived: false, name: r.function, tags: '', notes: '',
        subjectKey: key, subjectName1: person.firstName, subjectName2: person.lastName, subjectModelType: 'person', subjectType: person.gender,
        objectKey: r.vereinKey, objectName: org.name, objectType: org.type,
        type: 'employee', label: r.function, validFrom: '', validTo: '', price: 0, currency: 'CHF', periodicity: 'hourly', order: 1, state: 'active',
        index: addIdx(addIdx(addIdx(addIdx('', 'sk', key), 'sn', fullName), 'ok', r.vereinKey), 'on', org.name),
      };
      report.workrels.push(`${fullName} – ${org.name}`);
    }
    ops.push((b) => b.create(db.collection(col).doc(), doc));
  }
}

console.log(JSON.stringify({ mode: WRITE ? 'WRITE' : 'DRY RUN', tenant: TENANT, orgs: orgGroups.size, persons: personGroups.size,
  ops: ops.length, ...report }, null, 2));
if (report.namesakes.length) { console.error('same name as an existing bka person — put the okey into the CSV before --write'); if (WRITE) process.exit(1); }

if (WRITE) {
  for (let i = 0; i < ops.length; i += 400) {
    const b = db.batch();
    ops.slice(i, i + 400).forEach((op) => op(b));
    await b.commit();
  }
  console.log(`committed ${ops.length} operations`);
} else console.log('Dry run — pass --write to apply.');
