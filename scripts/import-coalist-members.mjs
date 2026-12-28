/**
 * ONE-OFF: members of the Coalist Genossenschaft (hub.coalist.ch) into tenant bka (2026-12-28).
 * Dry run by default; `--write` to apply. Idempotent and never overwrites: existing rows only gain what they lack.
 *
 *   node scripts/import-coalist-members.mjs --dir=<folder> [--only=<person name>] [--write]
 *
 * <folder> (kept OUTSIDE the repo) holds data.json ({ members[], companies[] }) and ready/p-<k>.png (portraits),
 * ready/c-<k>.png (logos), already upright, at most 1000 px and without metadata,
 * and match.json (hub name → existing person okey, see PERSON). `--only` limits the run to one member and their company.
 *
 * 1. Company → org 'legalEntity' (matched by name, else created), postal address and logo only where missing,
 *    membership in Coalist Genossenschaft.
 * 2. Person (matched by PERSON below, checked by hand; else created): email, phone, github, linkedin, twitter,
 *    twitch and postal address, portrait where missing, skills and cv in the notes, workrel with the title.
 *
 * Never prints an email address or phone number. Requires gcloud application-default credentials.
 */
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { existsSync, readFileSync } from 'node:fs';
import { avatarDoc } from './lib/avatar-doc.mjs';

const TENANT = 'bka';
const COALIST = '2vqlzjoy1b1julu2mmy8';
const SOURCE = 'Quelle: Coalist Hub';
const SOURCE_NOTE = `${SOURCE} (2026-12-28)`;
const END_FUTURE = '99991231';

const ARGS = process.argv.slice(2);
const WRITE = ARGS.includes('--write');
const arg = (n) => ARGS.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const DIR = arg('dir');
const ONLY = arg('only');
if (!DIR) { console.error('usage: node scripts/import-coalist-members.mjs --dir=<folder> [--only=<name>] [--write]'); process.exit(1); }

const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const fold = (s) => clean(s).toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue')
  .normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const addIdx = (idx, key, val) => (val ? `${idx}${idx ? ' ' : ''}${key}:${val}` : idx);
const phoneKey = (s) => String(s ?? '').replace(/\D/g, '').replace(/^00/, '').replace(/^0/, '41');
const formatPhone = (s) => { const m = phoneKey(s).match(/^41(\d{2})(\d{3})(\d{2})(\d{2})$/); if (!m) throw new Error('unexpected phone format'); return `+41 ${m.slice(1).join(' ')}`; };
const handle = (s) => clean(s).replace(/^(https?:\/\/)?([\w-]+\.)*(github|linkedin)\.com\/(in\/)?/i, '').replace(/^@/, '').replace(/\/+$/, '');

/** Hub name → okey of the existing person, decided by hand; '' = a namesake who gets a new record. */
const PERSON = JSON.parse(readFileSync(`${DIR}/match.json`, 'utf8'));
const data = JSON.parse(readFileSync(`${DIR}/data.json`, 'utf8'));
const members = data.members.map((m) => ({ ...m, name: clean(m.name), company: clean(m.company).replace(/,$/, '') })).filter((m) => !ONLY || m.name === ONLY);
const companies = data.companies.map((c) => ({ ...c, name: clean(c.name) })).filter((c) => members.some((m) => m.company === c.name));
if (!members.length) throw new Error('no member selected');
for (const m of members) if (!companies.some((c) => c.name === m.company)) throw new Error(`${m.name}: company «${m.company}» not in data.json`);

initializeApp({ projectId: 'bkaiser-org', storageBucket: 'bkaiser-org.appspot.com' });
const db = getFirestore();
const bucket = getStorage().bucket();
const live = async (col, field, val) => (await db.collection(col).where(field, '==', val).get()).docs.filter((d) => !d.data().isArchived);

const report = { orgsCreated: 0, orgsMatched: [], personsCreated: 0, personsMatched: [], addresses: {}, skippedAddresses: 0, logos: 0,
  portraits: 0, keptAvatar: [], noPortrait: 0, memberships: 0, workrels: 0, workrelsKept: [], notes: 0, noTitle: [], unusable: [] };
const units = [];   // one unit = one company or one person: { uploads, ops }, committed atomically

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
const urlKey = (s) => clean(s).toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/+$/, '');
const sameAddress = (v, f) => {
  if (f.addressChannel === 'postal') return v.addressChannel === 'postal';   // a postal address is only added where none exists
  if (v.addressChannel !== f.addressChannel) return false;
  if (f.addressChannel === 'email') return clean(v.email).toLowerCase() === f.email.toLowerCase();
  if (f.addressChannel === 'phone') return phoneKey(v.phone) === phoneKey(f.phone);
  return urlKey(v.url) === urlKey(f.url);
};
function addAddresses(unit, existing, parentKey, ownerName, wanted) {
  const fav = new Set(existing.filter((v) => v.isFavorite).map((v) => v.addressChannel));
  for (const f of wanted) {
    if (existing.some((v) => sameAddress(v, f))) { report.skippedAddresses++; continue; }
    const a = addressDoc(parentKey, ownerName, { ...f, isFavorite: !fav.has(f.addressChannel) });
    fav.add(f.addressChannel);
    unit.ops.push((b) => b.create(db.collection('addresses').doc(), a));
    const kind = f.addressChannelLabel || f.addressChannel;
    report.addresses[kind] = (report.addresses[kind] ?? 0) + 1;
  }
}
/** ['c/o X', 'Strasse 1', '8000 Zürich', 'Switzerland'] → postal fields. */
function postal(lines, usage) {
  const l = lines.map(clean).filter((x) => x && x !== 'Switzerland');
  const zip = l.pop().match(/^(\d{4}) (.+)$/);
  const street = l.pop().match(/^(.*?)\s+(\d+\s?\w*)$/);
  if (!zip || !street || l.length > 1) throw new Error(`unexpected postal address: ${lines.join(' / ')}`);
  return { addressChannel: 'postal', addressUsage: usage, addressValue2: l[0] ?? '', streetName: street[1], streetNumber: street[2], zipCode: zip[1], city: zip[2], countryCode: 'CH' };
}
/** Queues the picture unless the subject already has an avatar. */
async function addPicture(unit, type, key, personTenants, file) {
  const av = avatarDoc(type, key, TENANT, personTenants);
  const ref = db.collection('avatars').doc(av.id);
  if ((await ref.get()).exists) return 'kept';
  if (!existsSync(file)) return 'none';
  const body = readFileSync(file);
  const path = `tenant/${TENANT}/${type}/${key}/avatar/${Date.now()}.png`;
  unit.uploads.push({ path, body });
  unit.ops.push((b) => b.create(ref, { tenants: av.tenants, storagePath: path, isArchived: false }));
  return 'added';
}

const coalist = (await db.collection('orgs').doc(COALIST).get()).data();
if (!coalist || coalist.isArchived || coalist.name !== 'Coalist Genossenschaft') throw new Error('Coalist Genossenschaft not found');
const byTenant = async (col) => (await db.collection(col).where('tenants', 'array-contains', TENANT).get()).docs.filter((d) => !d.data().isArchived);
const [bkaOrgs, bkaPersons] = await Promise.all([byTenant('orgs'), byTenant('persons')]);

// ── 1. companies ────────────────────────────────────────────────────────────────────────
const orgOf = new Map();   // company name → { key, name, type }
for (const c of companies) {
  const unit = { label: c.name, uploads: [], ops: [] };
  const hits = bkaOrgs.filter((d) => fold(d.data().name) === fold(c.name));
  if (hits.length > 1) throw new Error(`${c.name}: ${hits.length} orgs with this name`);
  const hit = hits[0];
  const ref = hit?.ref ?? db.collection('orgs').doc();
  const org = { key: ref.id, name: hit ? hit.data().name : c.name, type: hit ? hit.data().type : 'legalEntity', bexioId: hit?.data().bexioId ?? '' };
  orgOf.set(c.name, org);
  const address = postal(c.address, 'work');
  if (hit) report.orgsMatched.push(`${c.name} → ${org.key}`);
  else {
    unit.ops.push((b) => b.create(ref, {
      name: c.name, type: 'legalEntity', dateOfFoundation: '', dateOfLiquidation: '', taxId: '', notes: SOURCE_NOTE, tags: '',
      bexioId: '', membershipCategoryKey: 'mcat', tenants: [TENANT], isArchived: false, favZipCode: '',
      index: addIdx(addIdx('', 'n', c.name), 'ot', 'legalEntity'),
    }));
    report.orgsCreated++;
  }
  const parentKey = `org.${org.key}`;
  addAddresses(unit, hit ? (await live('addresses', 'parentKey', parentKey)).map((d) => d.data()) : [], parentKey, org.name, [address]);
  if (await addPicture(unit, 'org', org.key, undefined, `${DIR}/ready/c-${c.k}.png`) === 'added') report.logos++;

  const member = hit ? (await live('memberships', 'memberKey', org.key)).some((d) => d.data().orgKey === COALIST) : false;
  if (!member) {
    unit.ops.push((b) => b.create(db.collection('memberships').doc(), {
      tenants: [TENANT], isArchived: false, tags: '', notes: SOURCE_NOTE,
      memberKey: org.key, memberName1: '', memberName2: org.name, memberModelType: 'org', memberType: org.type,
      memberNickName: '', memberAbbreviation: '', memberBirthYear: '', memberIsDeceased: false, memberDeathYear: '',
      memberZipCode: address.zipCode, memberBexioId: org.bexioId, memberId: '',
      orgKey: COALIST, orgName: coalist.name, orgModelType: 'org',
      dateOfEntry: '', dateOfExit: END_FUTURE, category: 'active', state: 'active', orgFunction: '',
      order: 1, relLog: '', relIsLast: true, rebate: 0, rebateReason: 'none', isOptedOut: false,
      index: `mn: ${org.name} mk:${org.key} ok:${COALIST} on:${coalist.name}`,
    }));
    report.memberships++;
  }
  units.push(unit);
}

// ── 2. persons ──────────────────────────────────────────────────────────────────────────
function profileNotes(m) {
  const out = [SOURCE_NOTE];
  const skills = m.skills.filter(([, s]) => s.length).map(([group, s]) => `${group}: ${s.map(([n, stars]) => `${n} ${stars}`).join(', ')}`);
  if (skills.length) out.push('Skills (1 bis 5 Sterne)', ...skills);
  for (const [head, items] of m.cv) {
    const v = items.map((i) => i.split('\n').map(clean).filter(Boolean).join(', ')).filter(Boolean);
    if (v.length) out.push(`${head}: ${v.join(head === 'Sprachen' ? ', ' : '; ')}`);
  }
  return out.join('\n');
}
for (const m of members) {
  const unit = { label: m.name, uploads: [], ops: [] };
  const [firstName, ...rest] = m.name.split(' ');
  const lastName = rest.join(' ');
  const namesakes = bkaPersons.filter((d) => fold(`${d.data().firstName} ${d.data().lastName}`) === fold(m.name));
  let hit;
  if (PERSON[m.name]) {
    hit = bkaPersons.find((d) => d.id === PERSON[m.name]);
    if (!hit) throw new Error(`${m.name}: ${PERSON[m.name]} is not a live bka person`);
  } else {
    // a rerun finds the person of the first run by the source note; any other namesake needs a decision in PERSON
    hit = namesakes.find((d) => (d.data().notes ?? '').includes(SOURCE));
    if (!hit && namesakes.length && !(m.name in PERSON)) throw new Error(`${m.name}: namesake ${namesakes.map((d) => d.id).join(', ')}: decide in PERSON`);
  }
  const ref = hit?.ref ?? db.collection('persons').doc();
  const key = ref.id;
  const old = hit?.data();
  const notes = profileNotes(m);
  if (hit) {
    report.personsMatched.push(`${m.name} → ${key}`);
    if (!(old.notes ?? '').includes(SOURCE)) { unit.ops.push((b) => b.update(ref, { notes: old.notes ? `${old.notes}\n${notes}` : notes })); report.notes++; }
  } else {
    unit.ops.push((b) => b.create(ref, {
      firstName, lastName, gender: 'male', tenants: [TENANT], isArchived: false, tags: '', notes,
      isDeceased: false, deathYear: '', accountTenants: [], isSystem: false, favZipCode: '', bexioId: '',
      usageImages: 0, usageDateOfBirth: 1, usagePostalAddress: 1, usageEmail: 1, usagePhone: 1, usageName: 1,
      index: addIdx(addIdx('', 'n', lastName), 'fn', firstName),
    }));
    report.personsCreated++; report.notes++;
  }
  const subject = { first: old?.firstName ?? firstName, last: old?.lastName ?? lastName, gender: old?.gender ?? 'male' };

  const wanted = [];
  for (const [icon, raw] of m.contacts) {
    const v = clean(raw);
    const kind = icon.replace('logo-', '');
    if (kind === 'mail') wanted.push({ addressChannel: 'email', email: v });
    else if (kind === 'call') wanted.push({ addressChannel: 'phone', phone: formatPhone(v), addressUsage: /^417[5-9]/.test(phoneKey(v)) ? 'mobile' : 'work' });
    else if (handle(v).includes('@') || !handle(v)) report.unusable.push(`${m.name}: ${kind}`);
    else if (kind === 'github') wanted.push({ addressChannel: 'web', addressChannelLabel: 'github', addressUsage: 'home', url: `https://github.com/${handle(v)}` });
    else if (kind === 'twitch') wanted.push({ addressChannel: 'web', addressChannelLabel: 'twitch', addressUsage: 'home', url: `https://www.twitch.tv/${handle(v)}` });
    else if (kind === 'linkedin' || kind === 'twitter') wanted.push({ addressChannel: kind, addressUsage: 'home', url: handle(v) });
    else throw new Error(`${m.name}: unknown contact ${kind}`);
  }
  for (const [head, text] of m.other) {
    const a = head === 'Adresse' && clean(text).match(/^Adresse(.+?) (\d{4}) (.+?)Switzerland$/);
    if (!a) throw new Error(`${m.name}: unknown block ${head}`);
    wanted.push(postal([a[1], `${a[2]} ${a[3]}`], 'home'));
  }
  const parentKey = `person.${key}`;
  addAddresses(unit, hit ? (await live('addresses', 'parentKey', parentKey)).map((d) => d.data()) : [], parentKey, `${subject.first} ${subject.last}`, wanted);

  const pic = await addPicture(unit, 'person', key, old?.tenants ?? [TENANT], `${DIR}/ready/p-${m.k}.png`);
  if (pic === 'added') report.portraits++; else if (pic === 'kept') report.keptAvatar.push(m.name); else report.noPortrait++;

  const org = orgOf.get(m.company);
  const title = clean(m.title);
  if (!title) report.noTitle.push(m.name);
  const wr = hit ? (await live('workrels', 'subjectKey', key)).find((d) => d.data().objectKey === org.key) : undefined;
  if (wr) {
    const fill = title && !wr.data().name && !wr.data().label;
    if (fill) unit.ops.push((b) => b.update(wr.ref, { name: title, label: title }));
    report.workrelsKept.push(`${m.name}${fill ? ' (title filled)' : ''}`);
  } else {
    unit.ops.push((b) => b.create(db.collection('workrels').doc(), {
      tenants: [TENANT], isArchived: false, name: title, tags: '', notes: '',
      subjectKey: key, subjectName1: subject.first, subjectName2: subject.last, subjectModelType: 'person', subjectType: subject.gender,
      objectKey: org.key, objectName: org.name, objectType: org.type,
      type: 'employee', label: title, validFrom: '', validTo: '', price: 0, currency: 'CHF', periodicity: 'hourly', order: 1, state: 'active',
      index: `sk:${key} sn:${subject.first} ${subject.last} ok:${org.key} on:${org.name}`,
    }));
    report.workrels++;
  }
  units.push(unit);
}

console.log(JSON.stringify({ mode: WRITE ? 'WRITE' : 'DRY RUN', members: members.length, companies: companies.length,
  ops: units.reduce((n, u) => n + u.ops.length, 0), ...report }, null, 2));

if (WRITE) {
  for (const u of units) {
    if (!u.ops.length) continue;
    for (const f of u.uploads) await bucket.file(f.path).save(f.body, { contentType: 'image/png', resumable: false });
    const b = db.batch();
    u.ops.forEach((op) => op(b));
    await b.commit();
  }
  console.log('committed');
}
