/**
 * ONE-OFF: church staff of Stäfa into tenant bka (2026-12-09).
 * Dry run by default; `--write` to apply. Idempotent: existing rows are matched, never duplicated.
 *
 *   node scripts/import-church-staff.mjs --profile=ref|kath --data=<persons.json> [--write]
 *
 * --data (kept OUTSIDE the repo: names, emails, phones, addresses) is the scraped staff index of a
 * kirchenweb.ch site: [{ slug, title, firstName, lastName, emails[], phones[{label,value}],
 * street, zip, city, birthday, function, activities[], imgFile }]. `imgFile` is a JPEG on disk ('' = none).
 *
 * 1. profile.shareOrgsFrom: every org of that tenant (and its live addresses and avatar) becomes visible in bka.
 * 2. Every person: matched by exact first + last name (not archived, or profile.aliases), else created in bka.
 *    Contact data goes in as WORK addresses (email, phones, postal, profile url), the portrait becomes
 *    the bka avatar (only where the person has no avatar yet), and a workrel to profile.orgName
 *    carries the function as label.
 * 3. profile.sharedWith persons are also made visible in that tenant (person, addresses, avatar, workrel).
 *
 * Never prints an email address or phone number. Requires gcloud application-default credentials.
 */
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { readFileSync } from 'node:fs';
import { avatarDoc } from './lib/avatar-doc.mjs';

const TENANT = 'bka';
const PROFILES = {
  ref: {   // www.ref-staefa-hombrechtikon.ch/luzius.appenzeller
    site: 'https://www.ref-staefa-hombrechtikon.ch', orgName: 'Ref. Kirchgemeinde Stäfa', orgTenant: 'la21staefa',
    shareOrgsFrom: 'la21staefa', sharedWith: { 'cornelia.bizzarri': 'la21staefa' },
    skip: ['jugend.praktikum'],   // a vacancy placeholder, not a person
    board: ['Mitglied Kirchenpflege', 'Mitglied RPK'], volunteer: [], aliases: {},
  },
  kath: {  // www.pfarreistaefa.ch/andrea.beeler
    site: 'https://www.pfarreistaefa.ch', orgName: 'Katholische Kirche Stäfa', orgTenant: TENANT,
    shareOrgsFrom: '', sharedWith: {}, skip: [],
    board: ['Kirchenpflege', 'Rechnungsprüfungskommission', 'Kirchenstiftung', 'Synodale'],
    volunteer: ['Pfarreirat', 'Frauenverein', 'JEKAMI-Jassen', 'Ökumen. Kerzenziehen'],
    aliases: { 'katharina.maier': 'NZG8ZgHMUnyhw3pV2HPQ' },   // = Katharina Maier-Boesch (Singschule), imported from the ref site
  },
};
const FEMALE = new Set(['Cornelia', 'Marta', 'Agnes', 'Monika', 'Kathrin', 'Claudia', 'Elisabeth', 'Barbara', 'Annette', 'Corinne',
  'Soyoung', 'Evelyne', 'Sonja', 'Katharina', 'Maria', 'Ursula', 'Maja', 'Dunja', 'Anne', 'Chiara', 'Sibylle', 'Marina', 'Vanessa',
  'Andrea', 'Romana', 'Anna', 'Gabriela', 'Olga', 'Madeleine', 'Therese', 'Regula', 'Anella', 'Nadine', 'Malgorzata', 'Loredana',
  'Fabiola', 'Stephanie', 'Theresia', 'Franziska', 'Michela', 'Edith', 'Mina', 'Anika', 'Birgit', 'Theres', 'Irmgard']);

const ARGS = process.argv.slice(2);
const WRITE = ARGS.includes('--write');
const DATA = ARGS.find((a) => a.startsWith('--data='))?.slice(7);
const P = PROFILES[ARGS.find((a) => a.startsWith('--profile='))?.slice(10)];
if (!DATA || !P) { console.error('usage: node scripts/import-church-staff.mjs --profile=ref|kath --data=<persons.json> [--write]'); process.exit(1); }
const people = JSON.parse(readFileSync(DATA, 'utf8')).filter((p) => !P.skip.includes(p.slug));
const SITE = P.site;

initializeApp({ projectId: 'bkaiser-org', storageBucket: 'bkaiser-org.appspot.com' });
const db = getFirestore();
const bucket = getStorage().bucket();

const TODAY = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Zurich' }).format(new Date());
const SOURCE_HOST = new URL(SITE).hostname.replace(/^www\./, '');
const SOURCE_NOTE = `Quelle: ${SOURCE_HOST} (${TODAY})`;
const union = (a, b) => [...new Set([...(a ?? []), ...b])];
const addIdx = (idx, key, val) => (val ? `${idx}${idx ? ' ' : ''}${key}:${val}` : idx);
const fullName = (p) => `${p.firstName} ${p.lastName}`.trim();
const digits = (s) => String(s ?? '').replace(/\D/g, '').replace(/^0041/, '41').replace(/^0/, '41');
const toIntl = (local) => { const d = local.replace(/\s/g, ''); return d.startsWith('0') ? `+41 ${d.slice(1, 3)} ${d.slice(3, 6)} ${d.slice(6, 8)} ${d.slice(8)}` : local; };
const splitStreet = (s) => { const m = s.match(/^(.*?)\s+(\d+\w*)$/); return m ? [m[1], m[2]] : [s, '']; };

const report = { orgs: [], orgAddresses: 0, orgAvatars: 0, created: [], matched: [], addresses: 0, avatars: 0, noAvatar: [], workrels: 0, personUpdates: [], shared: [] };
const ops = [];        // (batch) => void
const uploads = [];    // { file, path }

// ── 1. orgs of profile.shareOrgsFrom → bka ──────────────────────────────────────────────
if (P.shareOrgsFrom) {
  const orgs = await db.collection('orgs').where('tenants', 'array-contains', P.shareOrgsFrom).get();
  for (const d of orgs.docs) {
    const o = d.data();
    if (o.isArchived) continue;
    if (!o.tenants.includes(TENANT)) { ops.push((b) => b.update(d.ref, { tenants: union(o.tenants, [TENANT]) })); report.orgs.push(o.name); }
    const ads = await db.collection('addresses').where('parentKey', '==', `org.${d.id}`).get();
    for (const a of ads.docs) {
      const v = a.data();
      if (v.isArchived || v.tenants?.includes(TENANT)) continue;
      ops.push((b) => b.update(a.ref, { tenants: union(v.tenants, [TENANT]), collectedBy: v.collectedBy ?? v.tenants }));
      report.orgAddresses++;
    }
    // the org avatar is the shared `org.<okey>` doc ['system'] — created only if missing, never overwritten.
    // Source of the picture: the donor tenant's old tenant-prefixed doc.
    const shared = avatarDoc('org', d.id, TENANT);
    const sharedRef = db.collection('avatars').doc(shared.id);
    const sharedSnap = await sharedRef.get();
    const av = await db.collection('avatars').doc(`${P.shareOrgsFrom}.org.${d.id}`).get();
    if (!sharedSnap.exists && av.exists && !av.data().isArchived) {
      ops.push((b) => b.create(sharedRef, { tenants: shared.tenants, storagePath: av.data().storagePath, isArchived: false }));
      report.orgAvatars++;
    }
  }
}
const orgHits = (await db.collection('orgs').where('name', '==', P.orgName).where('tenants', 'array-contains', P.orgTenant).get()).docs.filter((d) => !d.data().isArchived);
if (orgHits.length !== 1) throw new Error(`org '${P.orgName}': ${orgHits.length} matches in ${P.orgTenant}`);
const refOrg = { key: orgHits[0].id, ...orgHits[0].data() };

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
  const SHARE = P.sharedWith[p.slug];   // second tenant for this person, or undefined
  const shared = !!SHARE;
  const tenants = shared ? [TENANT, SHARE] : [TENANT];
  const gender = FEMALE.has(p.firstName) ? 'female' : 'male';
  const fnNote = p.function ? `${p.function}\n${SOURCE_NOTE}` : SOURCE_NOTE;

  const alias = P.aliases[p.slug];
  const hits = alias ? [await db.collection('persons').doc(alias).get()].filter((d) => d.exists && !d.data().isArchived)
    : (await db.collection('persons').where('lastName', '==', p.lastName).get()).docs.filter((d) => d.data().firstName === p.firstName && !d.data().isArchived);
  if (alias && hits.length === 0) throw new Error(`${name}: alias ${alias} missing`);
  if (hits.length > 1) throw new Error(`${name}: ${hits.length} persons with this name — decide by hand`);

  let key, existing;
  if (hits.length === 1) {
    key = hits[0].id; existing = hits[0].data();
    const patch = {};
    if (tenants.some((t) => !existing.tenants.includes(t))) patch.tenants = union(existing.tenants, tenants);
    if (p.title && !existing.title) patch.title = p.title;
    if (gender === 'female' && existing.gender !== 'female') patch.gender = 'female';
    if (!(existing.notes ?? '').includes(SOURCE_HOST)) patch.notes = existing.notes ? `${existing.notes}\n${fnNote}` : fnNote;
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
  if (shared) report.shared.push(`${name} → ${SHARE}`);
  const parentKey = `person.${key}`;

  // addresses — existing rows of this person decide duplicates and favourites
  const live = existing ? (await db.collection('addresses').where('parentKey', '==', parentKey).get()).docs.filter((d) => !d.data().isArchived) : [];
  if (shared) for (const d of live) {
    const v = d.data();
    if (!v.tenants.includes(SHARE)) ops.push((b) => b.update(d.ref, { tenants: union(v.tenants, [SHARE]) }));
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

  // avatar — one doc `person.<key>` carrying the person's tenants (no per-tenant copies)
  const av = avatarDoc('person', key, TENANT, union(existing?.tenants, tenants));
  const avRef = db.collection('avatars').doc(av.id);
  const avSnap = await avRef.get();
  const storagePath = avSnap.exists ? avSnap.data().storagePath : undefined;
  if (!avSnap.exists && p.imgFile) {
    const path = `tenant/${TENANT}/person/${key}/avatar/${Date.now()}.jpg`;
    uploads.push({ file: p.imgFile, path });
    ops.push((b) => b.create(avRef, { tenants: av.tenants, storagePath: path, isArchived: false }));
    report.avatars++;
  } else if (!storagePath) report.noAvatar.push(name);
  else {
    if (p.imgFile) report.noAvatar.push(`${name} (keeps existing avatar)`);
    const have = avSnap.data().tenants ?? [];
    if (av.tenants.some((t) => !have.includes(t))) ops.push((b) => b.update(avRef, { tenants: union(have, av.tenants) }));
  }

  // workrel
  const wr = existing ? (await db.collection('workrels').where('subjectKey', '==', key).where('objectKey', '==', refOrg.key).get()).docs.filter((d) => !d.data().isArchived) : [];
  if (wr.length === 0) {
    const label = p.activities.join(', ');
    const w = {
      tenants, isArchived: false, name: label, tags: '', notes: '',
      subjectKey: key, subjectName1: p.firstName, subjectName2: p.lastName, subjectModelType: 'person', subjectType: gender,
      objectKey: refOrg.key, objectName: refOrg.name, objectType: refOrg.type,
      type: p.activities.some((a) => P.board.includes(a)) ? 'boardMember' : p.activities.length && p.activities.every((a) => P.volunteer.includes(a)) ? 'volunteer' : 'employee',
      label, validFrom: '', validTo: '', price: 0, currency: 'CHF', periodicity: 'hourly', order: 1, state: 'active',
    };
    w.index = addIdx(addIdx(addIdx(addIdx('', 'sk', key), 'sn', `${p.firstName} ${p.lastName}`), 'ok', refOrg.key), 'on', refOrg.name);
    ops.push((b) => b.create(db.collection('workrels').doc(), w));
    report.workrels++;
  } else if (shared) for (const d of wr) {
    if (!d.data().tenants.includes(SHARE)) ops.push((b) => b.update(d.ref, { tenants: union(d.data().tenants, [SHARE]) }));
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
