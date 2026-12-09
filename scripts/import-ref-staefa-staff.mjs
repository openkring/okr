/**
 * ONE-OFF: Ref. Kirchgemeinde Stäfa staff into tenant bka (2026-12-09).
 * Dry run by default; `--write` to apply. Idempotent: existing rows are matched, never duplicated.
 *
 *   node scripts/import-ref-staefa-staff.mjs --data=<persons.json> [--write]
 *
 * --data (kept OUTSIDE the repo: names, emails, phones, addresses) is the scraped staff index of
 * www.ref-staefa-hombrechtikon.ch: [{ slug, title, firstName, lastName, emails[], phones[{label,value}],
 * street, zip, city, birthday, function, activities[], imgFile }]. `imgFile` is a JPEG on disk ('' = none).
 *
 * 1. Every org of tenant la21staefa (and its live addresses and avatar) becomes visible in bka.
 * 2. Every person: matched by exact first + last name (not archived), else created in bka.
 *    Contact data goes in as WORK addresses (email, phones, postal, profile url), the portrait becomes
 *    the bka avatar (only where the person has no avatar yet), and a workrel to
 *    'Ref. Kirchgemeinde Stäfa' carries the function as label.
 * 3. SHARED_WITH_LA21 persons are also made visible in la21staefa (person, addresses, avatar, workrel).
 *
 * Never prints an email address or phone number. Requires gcloud application-default credentials.
 */
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { readFileSync } from 'node:fs';

const TENANT = 'bka';
const SOURCE_TENANT = 'la21staefa';
const REF_ORG_NAME = 'Ref. Kirchgemeinde Stäfa';
const SHARED_WITH_LA21 = new Set(['cornelia.bizzarri']);
const SKIP = new Set(['jugend.praktikum']);   // a vacancy placeholder, not a person
const BOARD_FUNCTIONS = ['Mitglied Kirchenpflege', 'Mitglied RPK'];
const FEMALE = new Set(['Cornelia', 'Marta', 'Agnes', 'Monika', 'Kathrin', 'Claudia', 'Elisabeth', 'Barbara', 'Annette', 'Corinne',
  'Soyoung', 'Evelyne', 'Sonja', 'Katharina', 'Maria', 'Ursula', 'Maja', 'Dunja', 'Anne', 'Chiara', 'Sibylle', 'Marina', 'Vanessa']);
const SITE = 'https://www.ref-staefa-hombrechtikon.ch';

const ARGS = process.argv.slice(2);
const WRITE = ARGS.includes('--write');
const DATA = ARGS.find((a) => a.startsWith('--data='))?.slice(7);
if (!DATA) { console.error('usage: node scripts/import-ref-staefa-staff.mjs --data=<persons.json> [--write]'); process.exit(1); }
const people = JSON.parse(readFileSync(DATA, 'utf8')).filter((p) => !SKIP.has(p.slug));

initializeApp({ projectId: 'bkaiser-org', storageBucket: 'bkaiser-org.appspot.com' });
const db = getFirestore();
const bucket = getStorage().bucket();

const TODAY = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Zurich' }).format(new Date());
const SOURCE_NOTE = `Quelle: ref-staefa-hombrechtikon.ch (${TODAY})`;
const union = (a, b) => [...new Set([...(a ?? []), ...b])];
const addIdx = (idx, key, val) => (val ? `${idx}${idx ? ' ' : ''}${key}:${val}` : idx);
const fullName = (p) => `${p.firstName} ${p.lastName}`.trim();
const digits = (s) => String(s ?? '').replace(/\D/g, '').replace(/^0041/, '41').replace(/^0/, '41');
const toIntl = (local) => { const d = local.replace(/\s/g, ''); return d.startsWith('0') ? `+41 ${d.slice(1, 3)} ${d.slice(3, 6)} ${d.slice(6, 8)} ${d.slice(8)}` : local; };
const splitStreet = (s) => { const m = s.match(/^(.*?)\s+(\d+\w*)$/); return m ? [m[1], m[2]] : [s, '']; };

const report = { orgs: [], orgAddresses: 0, orgAvatars: 0, created: [], matched: [], addresses: 0, avatars: 0, noAvatar: [], workrels: 0, personUpdates: [], la21: [] };
const ops = [];        // (batch) => void
const uploads = [];    // { file, path }

// ── 1. la21staefa orgs → bka ──────────────────────────────────────────────────────────
const orgs = await db.collection('orgs').where('tenants', 'array-contains', SOURCE_TENANT).get();
let refOrg;
for (const d of orgs.docs) {
  const o = d.data();
  if (o.isArchived) continue;
  if (o.name === REF_ORG_NAME) refOrg = { key: d.id, ...o };
  if (!o.tenants.includes(TENANT)) { ops.push((b) => b.update(d.ref, { tenants: union(o.tenants, [TENANT]) })); report.orgs.push(o.name); }
  const ads = await db.collection('addresses').where('parentKey', '==', `org.${d.id}`).get();
  for (const a of ads.docs) {
    const v = a.data();
    if (v.isArchived || v.tenants?.includes(TENANT)) continue;
    ops.push((b) => b.update(a.ref, { tenants: union(v.tenants, [TENANT]), collectedBy: v.collectedBy ?? v.tenants }));
    report.orgAddresses++;
  }
  const av = await db.collection('avatars').doc(`${SOURCE_TENANT}.org.${d.id}`).get();
  const mine = await db.collection('avatars').doc(`${TENANT}.org.${d.id}`).get();
  if (av.exists && !av.data().isArchived && !mine.exists) {
    ops.push((b) => b.create(mine.ref, { tenants: [TENANT], storagePath: av.data().storagePath, isArchived: false }));
    report.orgAvatars++;
  }
}
if (!refOrg) throw new Error(`org '${REF_ORG_NAME}' not found in ${SOURCE_TENANT}`);

// ── 2. persons ────────────────────────────────────────────────────────────────────────
function addressDoc(tenants, parentKey, ownerName, fields) {
  const a = {
    addressChannel: 'email', addressChannelLabel: '', addressUsage: 'work', addressUsageLabel: '',
    email: '', phone: '', iban: '', ssn: '', dob: '', dod: '', streetName: '', streetNumber: '', addressValue2: '',
    zipCode: '', city: '', countryCode: '', locationKey: '', validFrom: '', validTo: '', url: '',
    isFavorite: false, isCc: false, isValidated: false, isArchived: false, tags: '', notes: '',
    tenants, collectedBy: [TENANT], parentKey, ...fields,
  };
  const value = a.addressChannel === 'phone' ? a.phone.replace(/\s/g, '') : a.addressChannel === 'email' ? a.email
    : a.addressChannel === 'postal' ? `${a.streetName}${a.streetNumber}${a.countryCode}${a.zipCode}${a.city}` : a.addressChannel === 'dob' ? '' : a.url;
  a.index = `n:${value} p:${parentKey} o:${ownerName}`;
  return a;
}

for (const p of people) {
  const name = fullName(p);
  const shared = SHARED_WITH_LA21.has(p.slug);
  const tenants = shared ? [TENANT, SOURCE_TENANT] : [TENANT];
  const gender = FEMALE.has(p.firstName) ? 'female' : 'male';
  const fnNote = p.function ? `${p.function}\n${SOURCE_NOTE}` : SOURCE_NOTE;

  const hits = (await db.collection('persons').where('lastName', '==', p.lastName).get()).docs
    .filter((d) => d.data().firstName === p.firstName && !d.data().isArchived);
  if (hits.length > 1) throw new Error(`${name}: ${hits.length} persons with this name — decide by hand`);

  let key, existing;
  if (hits.length === 1) {
    key = hits[0].id; existing = hits[0].data();
    const patch = {};
    if (tenants.some((t) => !existing.tenants.includes(t))) patch.tenants = union(existing.tenants, tenants);
    if (p.title && !existing.title) patch.title = p.title;
    if (gender === 'female' && existing.gender !== 'female') patch.gender = 'female';
    if (!(existing.notes ?? '').includes('ref-staefa-hombrechtikon.ch')) patch.notes = existing.notes ? `${existing.notes}\n${fnNote}` : fnNote;
    if (Object.keys(patch).length) { ops.push((b) => b.update(hits[0].ref, patch)); report.personUpdates.push(`${name}: ${Object.keys(patch).join(',')}`); }
    report.matched.push(`${name} (${key})`);
  } else {
    const ref = db.collection('persons').doc();
    key = ref.id; existing = undefined;
    const doc = {
      firstName: p.firstName, lastName: p.lastName, tenants, isArchived: false, tags: '', notes: fnNote,
      gender, isDeceased: false, deathYear: '', accountTenants: [], isSystem: false, favZipCode: '', bexioId: '',
      usageImages: 0, usageDateOfBirth: 1, usagePostalAddress: 1, usageEmail: 1, usagePhone: 1, usageName: 1,
      index: addIdx(addIdx('', 'n', p.lastName), 'fn', p.firstName),
    };
    if (p.title) doc.title = p.title;
    ops.push((b) => b.create(ref, doc));
    report.created.push(name);
  }
  if (shared) report.la21.push(name);
  const parentKey = `person.${key}`;

  // addresses — existing rows of this person decide duplicates and favourites
  const live = existing ? (await db.collection('addresses').where('parentKey', '==', parentKey).get()).docs.filter((d) => !d.data().isArchived) : [];
  if (shared) for (const d of live) {
    const v = d.data();
    if (!v.tenants.includes(SOURCE_TENANT)) ops.push((b) => b.update(d.ref, { tenants: union(v.tenants, [SOURCE_TENANT]) }));
  }
  const hasFav = (ch) => live.some((d) => d.data().addressChannel === ch && d.data().isFavorite);
  const favTaken = new Set();
  const add = (fields) => {
    const ch = fields.addressChannel;
    const dup = live.some((d) => {
      const v = d.data();
      if (v.addressChannel !== ch) return false;
      if (ch === 'email') return v.email.trim().toLowerCase() === fields.email.toLowerCase();
      if (ch === 'phone') return digits(v.phone) === digits(fields.phone);
      if (ch === 'postal') return v.zipCode?.replace(/\D/g, '') === fields.zipCode && v.streetName?.toLowerCase().startsWith(fields.streetName.toLowerCase().slice(0, 6)) && (v.streetNumber || v.streetName).includes(fields.streetNumber);
      if (ch === 'dob') return true;   // scalar channel
      return v.url === fields.url;
    });
    if (dup) return;
    const isFavorite = ch !== 'dob' && !hasFav(ch) && !favTaken.has(ch);
    if (isFavorite) favTaken.add(ch);
    ops.push((b) => b.create(db.collection('addresses').doc(), addressDoc(tenants, parentKey, name, { ...fields, isFavorite })));
    report.addresses++;
  };
  for (const email of p.emails) add({ addressChannel: 'email', email: email.trim() });
  for (const ph of p.phones) add({ addressChannel: 'phone', phone: toIntl(ph.value), notes: ph.label });
  if (p.street && p.zip) {
    const [streetName, streetNumber] = splitStreet(p.street);
    add({ addressChannel: 'postal', streetName, streetNumber, zipCode: p.zip, city: p.city, countryCode: 'CH' });
  }
  add({ addressChannel: 'web', url: `${SITE}/${p.slug}` });
  if (p.birthday) { const [dd, mm, yyyy] = p.birthday.split('.'); add({ addressChannel: 'dob', addressUsage: 'home', dob: `${yyyy}${mm}${dd}` }); }

  // avatar
  const avDocs = await db.collection('avatars').where('__name__', 'in', [`${TENANT}.${parentKey}`, parentKey, `${SOURCE_TENANT}.${parentKey}`]).get();
  const avById = new Map(avDocs.docs.map((d) => [d.id, d.data()]));
  let storagePath = avById.get(`${TENANT}.${parentKey}`)?.storagePath ?? avById.get(parentKey)?.storagePath;
  if (!storagePath && p.imgFile) {
    storagePath = `tenant/${TENANT}/person/${key}/avatar/${Date.now()}.jpg`;
    uploads.push({ file: p.imgFile, path: storagePath });
    ops.push((b) => b.create(db.collection('avatars').doc(`${TENANT}.${parentKey}`), { tenants: [TENANT], storagePath, isArchived: false }));
    report.avatars++;
  } else if (!storagePath) report.noAvatar.push(name);
  else if (p.imgFile) report.noAvatar.push(`${name} (keeps existing avatar)`);
  if (shared && storagePath && !avById.has(`${SOURCE_TENANT}.${parentKey}`)) {
    ops.push((b) => b.create(db.collection('avatars').doc(`${SOURCE_TENANT}.${parentKey}`), { tenants: [SOURCE_TENANT], storagePath, isArchived: false }));
  }

  // workrel
  const wr = existing ? (await db.collection('workrels').where('subjectKey', '==', key).where('objectKey', '==', refOrg.key).get()).docs.filter((d) => !d.data().isArchived) : [];
  if (wr.length === 0) {
    const label = p.activities.join(', ');
    const w = {
      tenants, isArchived: false, name: label, tags: '', notes: '',
      subjectKey: key, subjectName1: p.firstName, subjectName2: p.lastName, subjectModelType: 'person', subjectType: gender,
      objectKey: refOrg.key, objectName: refOrg.name, objectType: refOrg.type,
      type: p.activities.some((a) => BOARD_FUNCTIONS.includes(a)) ? 'boardMember' : 'employee',
      label, validFrom: '', validTo: '', price: 0, currency: 'CHF', periodicity: 'hourly', order: 1, state: 'active',
    };
    w.index = addIdx(addIdx(addIdx(addIdx('', 'sk', key), 'sn', `${p.firstName} ${p.lastName}`), 'ok', refOrg.key), 'on', refOrg.name);
    ops.push((b) => b.create(db.collection('workrels').doc(), w));
    report.workrels++;
  } else if (shared) for (const d of wr) {
    if (!d.data().tenants.includes(SOURCE_TENANT)) ops.push((b) => b.update(d.ref, { tenants: union(d.data().tenants, [SOURCE_TENANT]) }));
  }
}

console.log(JSON.stringify({ mode: WRITE ? 'WRITE' : 'DRY RUN', refOrg: refOrg.key, ops: ops.length, uploads: uploads.length, ...report }, null, 2));

if (WRITE) {
  for (const u of uploads) await bucket.upload(u.file, { destination: u.path, metadata: { contentType: 'image/jpeg' } });
  console.log(`uploaded ${uploads.length} pictures`);
  for (let i = 0; i < ops.length; i += 150) {
    const b = db.batch();
    ops.slice(i, i + 150).forEach((op) => op(b));
    await b.commit();
  }
  console.log(`committed ${ops.length} operations`);
}
