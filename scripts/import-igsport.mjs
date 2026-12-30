#!/usr/bin/env node
/**
 * ONE-OFF: IG Sport Stäfa, its board group, its member clubs and the people the clubs present on their websites
 * into tenant bka (2026-12-30). Dry run by default; `--write` to apply. Safe to run again: what is there is skipped.
 *
 *   node scripts/import-igsport.mjs --data=<igsport.json> [--write]
 *
 * --data (kept OUTSIDE git: names, emails, phones, addresses). Picture paths are relative to that file.
 *   { parentOrg, group: { key, name, parentKey, source },
 *     orgs:    [{ key, source, isMember, dateOfFoundation, note, logoFile, addresses: [ADDRESS] }],
 *     persons: [{ key, isNew, notNamesakeOf?: [okey], firstName, lastName, nickname, gender, birthYear, source, imgFile,
 *                 addresses: [ADDRESS], memberships: [{ org | group, function, source }] }] }
 *   ADDRESS = the AddressModel fields that differ from the defaults, e.g. { addressChannel: 'email', email }.
 *
 * - Every org must exist already in bka. Missing addresses, logo and founding date are filled in; the note is
 *   appended once per source. `isMember` adds a membership of the org in `parentOrg`.
 * - A person is either matched by okey (reviewed by hand) or `isNew`. A new one whose name another live person
 *   has stops the run, unless that okey is listed in `notNamesakeOf`.
 * - Existing values win: a stored avatar, home address, founding date or function is never overwritten.
 * - A bare birth year goes into membership.memberBirthYear only; it is never expanded into a date (D-P4-9).
 * - A person membership in a tenant's default org (e.g. `scs`) is refused: it would open an app login there
 *   (handleMembershipAccountSync looks at the orgKey, not at the membership's tenants).
 *
 * The group memberships make onMembershipDocWritten provision a Matrix user per member and the group's room.
 * Never prints an email address or phone number. Requires gcloud application-default credentials.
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
if (!DATA) { console.error('usage: node scripts/import-igsport.mjs --data=<igsport.json> [--write]'); process.exit(1); }
const { parentOrg, group, orgs, persons } = JSON.parse(readFileSync(DATA, 'utf8'));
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
const ibanKey = (s) => String(s ?? '').replace(/\s/g, '').toUpperCase();
const streetKey = (a) => fold(`${a.streetName} ${a.streetNumber}`);

const ops = [];
const uploads = [];
const report = { addresses: {}, addressesSkipped: 0, logos: [], logosKept: [], created: [], matched: [], sharedInto: [], avatars: [], avatarsKept: [],
  noAvatar: 0, group: '', orgsUpdated: [], orgMemberships: [], memberships: 0, membershipsUpdated: [], functionsKept: [] };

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
    const value = ch === 'dob' ? '' : ch === 'postal' ? `${a.streetName}${a.streetNumber}${a.countryCode}${a.zipCode}${a.city}` : a.phone.replace(/\s/g, '') || a.email || ibanKey(a.iban) || a.url;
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
  if (!file) { report.noAvatar++; return; }
  const path = resolve(dirname(DATA), file);
  const contentType = MIME[extname(path).toLowerCase()];
  if (!existsSync(path) || !contentType) throw new Error(`${name}: picture ${file} missing or not jpg/png`);
  const storagePath = `tenant/${TENANT}/${modelType}/${key}/avatar/${Date.now()}${extname(path).toLowerCase()}`;
  uploads.push({ path, storagePath, contentType });
  ops.push((b) => b.create(ref, { tenants: av.tenants, storagePath, isArchived: false }));
  (modelType === 'org' ? report.logos : report.avatars).push(name);
}

/** The membership of a subject (person or org) in a target (org or group). */
function membershipDoc(subject, target, extra) {
  const m = {
    tenants: [TENANT], isArchived: false, tags: '', notes: '',
    memberNickName: '', memberAbbreviation: '', memberBirthYear: '', memberIsDeceased: false, memberDeathYear: '', memberZipCode: '',
    memberBexioId: '', memberId: '', ...subject, ...target,
    dateOfEntry: '', dateOfExit: '99991231', category: 'active', state: 'active', orgFunction: '',
    order: 1, relLog: '', relIsLast: true, rebate: 0, rebateReason: 'none', isOptedOut: false, ...extra,
  };
  m.index = addIdx(addIdx(addIdx(addIdx(addIdx('', 'mn', `${m.memberName1} ${m.memberName2}`), 'mk', m.memberKey), 'ok', m.orgKey), 'on', m.orgName), 'nn', m.memberNickName);
  return m;
}

async function liveMemberships(memberKey, orgKey) {
  return (await db.collection('memberships').where('memberKey', '==', memberKey).where('orgKey', '==', orgKey).get()).docs
    .filter((d) => !d.data().isArchived && d.data().tenants?.includes(TENANT));
}

// ── orgs, their details and their membership in the parent org ──────────────────────────
const targets = new Map();
const parent = (await db.collection('orgs').doc(parentOrg).get()).data();
if (!parent) throw new Error(`orgs/${parentOrg} missing`);
for (const o of orgs) {
  const ref = db.collection('orgs').doc(o.key);
  const org = (await ref.get()).data();
  if (!org || org.isArchived || !org.tenants.includes(TENANT)) throw new Error(`orgs/${o.key} is not a live org of ${TENANT}`);
  targets.set(o.key, { orgKey: o.key, orgName: org.name, orgModelType: 'org' });
  const patch = {};
  if (o.dateOfFoundation && !org.dateOfFoundation) patch.dateOfFoundation = o.dateOfFoundation;
  if (o.note && !(org.notes ?? '').includes(`Quelle: ${o.source} (`)) patch.notes = [org.notes?.trim(), o.note, `Quelle: ${o.source} (${TODAY})`].filter(Boolean).join('\n');
  if (Object.keys(patch).length) {
    ops.push((b) => b.update(ref, patch));
    report.orgsUpdated.push(`${org.name}: ${Object.keys(patch).join(', ')}`);
  }
  await planAddresses(`org.${o.key}`, org.name, o.addresses, true);
  await planAvatar('org', o.key, org.name, o.logoFile);
  if (o.isMember && !(await liveMemberships(o.key, parentOrg)).length) {
    const m = membershipDoc(
      { memberKey: o.key, memberName1: '', memberName2: org.name, memberModelType: 'org', memberType: org.type, memberZipCode: org.favZipCode ?? '', memberBexioId: org.bexioId ?? '' },
      { orgKey: parentOrg, orgName: parent.name, orgModelType: 'org' },
      { notes: `Quelle: https://igsport-staefa.ch/index.php/mitglieder/ (${TODAY})` });
    ops.push((b) => b.create(db.collection('memberships').doc(), m));
    report.orgMemberships.push(org.name);
  }
}

// ── the board group ─────────────────────────────────────────────────────────────────────
const groupRef = db.collection('groups').doc(group.key);
const storedGroup = (await groupRef.get()).data();
if (storedGroup && (storedGroup.isArchived || !storedGroup.tenants?.includes(TENANT))) throw new Error(`groups/${group.key} exists but is not a live group of ${TENANT}`);
if (!storedGroup) {
  // members only: the people in it have no app login, so no chat, calendar, tasks, files or page
  const g = {
    name: group.name, kind: 'group', notes: `Quelle: ${group.source} (${TODAY})`, tags: '', icon: 'group', subTitle: '', color: '',
    hasContent: false, hasChat: false, hasCalendar: false, hasTasks: false, hasFiles: false, filesFolder: '', hasMembers: true,
    email: '', hasManagedAlias: false, matrixRoomId: '', admins: [], parentKey: parentOrg, parentName: parent.name, parentModelType: 'org',
    visibility: '', notifyType: 'memberOnly', chatMode: 'shared', postPolicy: 'all', sourceGroupKeys: [], joinMode: 'optOut', allowReplyAll: false,
    newsletterScope: 'tenant', hasNewsletter: false, tenants: [TENANT], isArchived: false, index: `n:${group.name} k:${group.key}`,
  };
  ops.push((b) => b.create(groupRef, g));
  report.group = `created ${group.key}`;
}
targets.set(group.key, { orgKey: group.key, orgName: group.name, orgModelType: 'group' });

// ── persons and their memberships ───────────────────────────────────────────────────────
const defaultOrgs = new Set((await db.collection('app-config').get()).docs.map((d) => d.id));
const allPersons = (await db.collection('persons').get()).docs.filter((d) => !d.data().isArchived);
const allKeys = new Set();
for (const p of persons) {
  if (allKeys.has(p.key)) throw new Error(`${p.key} is listed twice`);
  allKeys.add(p.key);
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
      firstName: p.firstName, lastName: p.lastName, gender: p.gender, tenants: [TENANT], isArchived: false, tags: '', notes: note,
      isDeceased: false, deathYear: '', accountTenants: [], isSystem: false, favZipCode: '', bexioId: '',
      usageImages: 0, usageDateOfBirth: 1, usagePostalAddress: 1, usageEmail: 1, usagePhone: 1, usageName: 1,
      index: addIdx(addIdx('', 'n', p.lastName), 'fn', p.firstName),
    };
    if (p.nickname) person.nickname = p.nickname;
    const doc = person;
    ops.push((b) => b.create(ref, doc));
    report.created.push(`${p.firstName} ${p.lastName}`);
  }
  const fullName = `${person.firstName} ${person.lastName}`;
  const live = await planAddresses(`person.${p.key}`, fullName, p.addresses, snap.exists);
  await planAvatar('person', p.key, fullName, p.imgFile, person.tenants);

  const storedDob = live.find((v) => v.addressChannel === 'dob')?.dob ?? '';
  for (const e of p.memberships) {
    const target = targets.get(e.org ?? e.group);
    if (!target) throw new Error(`${p.key}: unknown target ${e.org ?? e.group}`);
    if (target.orgModelType === 'org' && defaultOrgs.has(target.orgKey)) throw new Error(`${p.key}: ${target.orgKey} is a tenant's default org, a membership would open a login there`);
    const found = snap.exists ? await liveMemberships(p.key, target.orgKey) : [];
    if (found.length) {
      for (const d of found) {
        const stored = d.data().orgFunction;
        if (!stored && e.function) {
          ops.push((b) => b.update(d.ref, { orgFunction: e.function }));
          report.membershipsUpdated.push(`${fullName}: ${e.function}`);
        } else if (stored !== e.function) report.functionsKept.push(`${fullName}: ${stored} (website: ${e.function})`);
      }
      continue;
    }
    const m = membershipDoc(
      { memberKey: p.key, memberName1: person.firstName, memberName2: person.lastName, memberModelType: 'person', memberType: person.gender,
        memberNickName: person.nickname ?? '', memberBirthYear: storedDob.slice(0, 4) || p.birthYear || '', memberIsDeceased: person.isDeceased ?? false,
        memberDeathYear: person.deathYear ?? '', memberZipCode: person.favZipCode ?? '', memberBexioId: person.bexioId ?? '' },
      target, { orgFunction: e.function, notes: `Quelle: ${e.source} (${TODAY})` });
    ops.push((b) => b.create(db.collection('memberships').doc(), m));
    report.memberships++;
  }
}

console.log(JSON.stringify({ mode: WRITE ? 'WRITE' : 'DRY RUN', tenant: TENANT, orgs: orgs.length, persons: persons.length,
  ops: ops.length, uploads: uploads.length, ...report }, null, 2));

if (WRITE) {
  for (const u of uploads) await bucket.upload(u.path, { destination: u.storagePath, metadata: { contentType: u.contentType } });
  console.log(`uploaded ${uploads.length} pictures`);
  // 450 operations per batch; a re-run after a failure skips what is already stored.
  // The first batch holds the orgs and the group, so no membership precedes its group.
  for (let n = 0; n < ops.length; n += 450) {
    const b = db.batch();
    ops.slice(n, n + 450).forEach((op) => op(b));
    await b.commit();
    console.log(`committed ${Math.min(n + 450, ops.length)} of ${ops.length} operations`);
  }
} else console.log('Dry run — pass --write to apply.');
