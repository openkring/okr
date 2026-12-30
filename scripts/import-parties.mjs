#!/usr/bin/env node
/**
 * ONE-OFF: local political parties and the people they present on their websites into tenant bka (2026-12-30).
 * Dry run by default; `--write` to apply. Safe to run again: whatever is already there is skipped.
 *
 *   node scripts/import-parties.mjs --data=<parties.json> [--write]
 *
 * --data (kept OUTSIDE git: names, emails, phones, addresses). Picture paths are relative to that file.
 *   { orgs:    [{ key, source, logoFile, addresses: [ADDRESS] }],
 *     persons: [{ key, isNew, notNamesakeOf?: [okey], org, firstName, lastName, title, gender, birthYear, dob,
 *                 function, office, source, imgFile, addresses: [ADDRESS] }] }
 *   ADDRESS = the AddressModel fields that differ from the defaults, e.g. { addressChannel: 'email', email }.
 *
 * - Every org must exist already as a `party` in bka; only missing addresses and a missing logo are added.
 * - A person is either matched by okey (reviewed by hand) or `isNew`. A new one whose name another live person
 *   has stops the run, unless that okey is listed in `notNamesakeOf`.
 * - Existing values win: a stored avatar, date of birth, home address or function is never overwritten.
 * - A person without `org` gets no membership; the office goes into the person's notes.
 * - A bare birth year goes into membership.memberBirthYear only; it is never expanded into a date (D-P4-9).
 *
 * Never prints an email address, phone number or IBAN. Requires gcloud application-default credentials.
 */
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, extname, resolve } from 'node:path';
import { avatarDoc } from './lib/avatar-doc.mjs';

const TENANT = 'bka';
const ARGS = process.argv.slice(2);
const WRITE = ARGS.includes('--write');
const DATA = ARGS.find((a) => a.startsWith('--data='))?.slice(7);
if (!DATA) { console.error('usage: node scripts/import-parties.mjs --data=<parties.json> [--write]'); process.exit(1); }
const { orgs, persons } = JSON.parse(readFileSync(DATA, 'utf8'));
const MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png' };

initializeApp({ projectId: 'bkaiser-org', storageBucket: 'bkaiser-org.appspot.com' });
const db = getFirestore();
const bucket = getStorage().bucket();

const TODAY = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Zurich' }).format(new Date());
const addIdx = (idx, key, val) => (val ? `${idx}${idx ? ' ' : ''}${key}:${val}` : idx);
const lower = (s) => String(s ?? '').trim().toLowerCase();
const fold = (s) => lower(s).normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const phoneKey = (s) => String(s ?? '').replace(/\D/g, '').replace(/^00/, '').replace(/^0/, '41');
const urlKey = (s) => lower(s).replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/$/, '');
const ibanKey = (s) => lower(s).replace(/\s/g, '');
const streetKey = (a) => fold(`${a.streetName} ${a.streetNumber}`);

const ops = [];
const uploads = [];
const report = { addresses: {}, addressesSkipped: 0, logos: [], logosKept: [], created: [], matched: [], sharedInto: [], avatars: [], avatarsKept: [],
  noAvatar: [], memberships: 0, membershipsUpdated: [] };

function sameAddress(v, f) {
  if (v.addressChannel !== f.addressChannel) return false;
  if (f.addressChannel === 'email') return lower(v.email) === lower(f.email);
  if (f.addressChannel === 'phone') return phoneKey(v.phone) === phoneKey(f.phone);
  if (f.addressChannel === 'postal') return streetKey(v) === streetKey(f);
  if (f.addressChannel === 'bankaccount') return ibanKey(v.iban) === ibanKey(f.iban);
  return urlKey(v.url) === urlKey(f.url);
}

/** Plans the missing addresses; returns all live rows of the parent. */
async function planAddresses(parentKey, ownerName, wanted, exists) {
  const live = exists ? (await db.collection('addresses').where('parentKey', '==', parentKey).get()).docs.map((d) => d.data()).filter((v) => !v.isArchived) : [];
  // Rows of another tenant are entered for bka too: onAddressChange merges the two (spec 1.193).
  // Exempt from that merge, and therefore compared across tenants: postal rows and the scalar dob channel.
  const known = live.filter((v) => v.tenants?.includes(TENANT) || ['postal', 'dob'].includes(v.addressChannel));
  const hasFav = new Set(live.filter((v) => v.isFavorite).map((v) => v.addressChannel));
  for (const f of wanted) {
    const ch = f.addressChannel;
    // a person has one home: never a second one from a website next to the stored one
    const isTaken = ch === 'dob' || (ch === 'postal' && parentKey.startsWith('person.'));
    if (known.some((v) => (isTaken ? v.addressChannel === ch : sameAddress(v, f)))) { report.addressesSkipped++; continue; }
    const a = {
      addressChannel: ch, addressChannelLabel: '', addressUsage: 'work', addressUsageLabel: '',
      email: '', phone: '', iban: '', ssn: '', dob: '', dod: '', streetName: '', streetNumber: '', addressValue2: '',
      zipCode: '', city: '', countryCode: '', locationKey: '', validFrom: '', validTo: '', url: '',
      isFavorite: ch !== 'dob' && f.addressUsage !== 'custom' && !hasFav.has(ch), isCc: false, isValidated: false, isArchived: false, tags: '', notes: '',
      tenants: [TENANT], collectedBy: [TENANT], parentKey, ...f,
    };
    const value = ch === 'dob' ? '' : ch === 'postal' ? `${a.streetName}${a.streetNumber}${a.countryCode}${a.zipCode}${a.city}` : a.phone.replace(/\s/g, '') || a.email || a.iban || a.url;
    a.index = `n:${value} p:${parentKey} o:${ownerName}`;
    if (a.isFavorite) hasFav.add(ch);
    known.push(a);
    ops.push((b) => b.create(db.collection('addresses').doc(), a));
    report.addresses[ch] = (report.addresses[ch] ?? 0) + 1;
  }
  return live;
}

/** Plans the avatar when the subject has none yet. */
async function planAvatar(modelType, key, name, file, personTenants) {
  const av = avatarDoc(modelType, key, TENANT, personTenants);
  const ref = db.collection('avatars').doc(av.id);
  const kept = modelType === 'org' ? report.logosKept : report.avatarsKept;
  const isTaken = (await db.getAll(ref, db.collection('avatars').doc(`${TENANT}.${modelType}.${key}`))).some((s) => s.exists);
  if (isTaken) { kept.push(name); return; }
  if (!file) { report.noAvatar.push(name); return; }
  const path = resolve(dirname(DATA), file);
  const contentType = MIME[extname(path).toLowerCase()];
  if (!existsSync(path) || !contentType) throw new Error(`${name}: picture ${file} missing or not jpg/png`);
  const storagePath = `tenant/${TENANT}/${modelType}/${key}/avatar/${Date.now()}${extname(path).toLowerCase()}`;
  uploads.push({ path, storagePath, contentType });
  ops.push((b) => b.create(ref, { tenants: av.tenants, storagePath, isArchived: false }));
  (modelType === 'org' ? report.logos : report.avatars).push(name);
}

// ── parties ─────────────────────────────────────────────────────────────────────────────
const orgDocs = new Map();
for (const o of orgs) {
  const snap = await db.collection('orgs').doc(o.key).get();
  const org = snap.data();
  if (!org || org.isArchived || org.type !== 'party' || !org.tenants.includes(TENANT)) throw new Error(`orgs/${o.key} is not a live party of ${TENANT}`);
  orgDocs.set(o.key, org);
  await planAddresses(`org.${o.key}`, org.name, o.addresses, true);
  await planAvatar('org', o.key, org.name, o.logoFile);
}

// ── persons and their memberships ───────────────────────────────────────────────────────
const allPersons = (await db.collection('persons').get()).docs.filter((d) => !d.data().isArchived);
for (const p of persons) {
  const org = orgDocs.get(p.org);
  if (p.org && !org) throw new Error(`${p.key}: unknown org ${p.org}`);
  const note = `Quelle: ${p.source} (${TODAY})`;
  const ref = db.collection('persons').doc(p.key);
  const snap = await ref.get();
  let person = snap.data();
  if (person?.isArchived) throw new Error(`persons/${p.key} is archived`);

  if (person) {
    if (fold(person.lastName) !== fold(p.lastName)) throw new Error(`persons/${p.key} has another last name than ${p.lastName}`);
    if (!person.tenants.includes(TENANT)) {
      person = { ...person, tenants: [...person.tenants, TENANT] };
      const { tenants } = person;
      ops.push((b) => b.update(ref, { tenants }));
      report.sharedInto.push(`${person.firstName} ${person.lastName}`);
    }
    report.matched.push(`${person.firstName} ${person.lastName}`);
  } else {
    if (!p.isNew) throw new Error(`persons/${p.key} missing`);
    const namesakes = allPersons.filter((d) => fold(d.data().lastName) === fold(p.lastName) && fold(d.data().firstName) === fold(p.firstName)
      && !(p.notNamesakeOf ?? []).includes(d.id));
    if (namesakes.length) throw new Error(`${p.firstName} ${p.lastName}: same name as ${namesakes.map((d) => d.id).join(', ')} — decide by hand`);
    person = {
      firstName: p.firstName, lastName: p.lastName, gender: p.gender, tenants: [TENANT], isArchived: false, tags: '', notes: org ? note : [p.office, note].filter(Boolean).join('\n'),
      isDeceased: false, deathYear: '', accountTenants: [], isSystem: false, favZipCode: '', bexioId: '',
      usageImages: 0, usageDateOfBirth: 1, usagePostalAddress: 1, usageEmail: 1, usagePhone: 1, usageName: 1,
      index: addIdx(addIdx('', 'n', p.lastName), 'fn', p.firstName),
    };
    if (p.title) person.title = p.title;
    const doc = person;
    ops.push((b) => b.create(ref, doc));
    report.created.push(`${p.firstName} ${p.lastName}`);
  }
  const fullName = `${person.firstName} ${person.lastName}`;
  const wanted = p.dob ? [...p.addresses, { addressChannel: 'dob', addressUsage: 'home', dob: p.dob }] : p.addresses;
  const live = await planAddresses(`person.${p.key}`, fullName, wanted, snap.exists);
  await planAvatar('person', p.key, fullName, p.imgFile, person.tenants);

  if (!org) continue; // party unknown: the person only, no membership

  const found = snap.exists ? (await db.collection('memberships').where('memberKey', '==', p.key).where('orgKey', '==', p.org).get()).docs
    .filter((d) => !d.data().isArchived && d.data().tenants?.includes(TENANT)) : [];
  if (found.length) {
    for (const d of found) if (!d.data().orgFunction && p.function) {
      ops.push((b) => b.update(d.ref, { orgFunction: p.function }));
      report.membershipsUpdated.push(`${fullName}: ${p.function}`);
    }
    continue;
  }
  const storedDob = live.find((v) => v.addressChannel === 'dob')?.dob ?? '';
  const m = {
    tenants: [TENANT], isArchived: false, tags: '', notes: [p.office, note].filter(Boolean).join('\n'),
    memberKey: p.key, memberName1: person.firstName, memberName2: person.lastName, memberModelType: 'person', memberType: person.gender,
    memberNickName: person.nickname ?? '', memberAbbreviation: '', memberBirthYear: storedDob.slice(0, 4) || p.birthYear || '',
    memberIsDeceased: person.isDeceased ?? false, memberDeathYear: person.deathYear ?? '', memberZipCode: person.favZipCode ?? '',
    memberBexioId: person.bexioId ?? '', memberId: '',
    orgKey: p.org, orgName: org.name, orgModelType: 'org',
    dateOfEntry: '', dateOfExit: '', category: 'active', state: 'active', orgFunction: p.function,
    order: 1, relLog: '', relIsLast: true, rebate: 0, rebateReason: 'none', isOptedOut: false,
  };
  m.index = addIdx(addIdx(addIdx(addIdx(addIdx('', 'mn', fullName), 'mk', p.key), 'ok', p.org), 'on', org.name), 'nn', m.memberNickName);
  ops.push((b) => b.create(db.collection('memberships').doc(), m));
  report.memberships++;
}

console.log(JSON.stringify({ mode: WRITE ? 'WRITE' : 'DRY RUN', tenant: TENANT, orgs: orgs.length, persons: persons.length,
  ops: ops.length, uploads: uploads.length, ...report }, null, 2));

if (WRITE) {
  for (const u of uploads) await bucket.upload(u.path, { destination: u.storagePath, metadata: { contentType: u.contentType } });
  console.log(`uploaded ${uploads.length} pictures`);
  // one batch: either everything is written or nothing
  if (ops.length > 450) throw new Error(`${ops.length} operations do not fit into one batch`);
  const b = db.batch();
  ops.forEach((op) => op(b));
  await b.commit();
  console.log(`committed ${ops.length} operations`);
} else console.log('Dry run — pass --write to apply.');
