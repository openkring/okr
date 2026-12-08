/**
 * ONE-OFF: LA21 Stäfa newsletter subscribers (2026-12-08).
 * Dry run by default; `--write` to apply. Idempotent: an active subscription is never duplicated.
 *
 *   node scripts/import-la21-newsletter.mjs --csv=<path> [--decisions=<json>] [--write]
 *
 * --decisions (kept OUTSIDE the repo: it holds names and addresses) resolves rows that would
 * otherwise create a duplicate, keyed by the normalised email:
 *   existing:          { personKey, favorite, addPersonTenants? }  → add the email to that person
 *   join:              { personKey, addressKey }                  → add la21staefa to person + its email row
 *   createWithWorkrel: { orgKey, workrelTenants }                 → new person + workrel to the org
 *
 * 1. CSV rows `firstName,lastName,email,,` — match a person by email inside tenant `la21staefa`
 *    (email address in the vault whose tenants[] contains la21staefa, parent person not archived).
 *    No match → create the person (tenants la21staefa + bka, contact data Protected as for every
 *    newsletter-only person, R21) with a favourite private ('home') email address.
 *    Then subscribe the person to `groups/la21staefa_newsletter` (source 'import').
 * 2. Every person with an active membership in `orgs/la21staefa` gets a subscription too.
 *
 * Never prints an email address. Requires gcloud application-default credentials.
 */
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { readFileSync } from 'node:fs';

const TENANT = 'la21staefa';
const PERSON_TENANTS = ['la21staefa', 'bka'];
const GROUP_KEY = 'la21staefa_newsletter';
const ORG_KEY = 'la21staefa';
const PERSON_PREFIX = 'person.';

const ARGS = process.argv.slice(2);
const WRITE = ARGS.includes('--write');
const CSV = ARGS.find((a) => a.startsWith('--csv='))?.slice(6);
const DECISIONS_PATH = ARGS.find((a) => a.startsWith('--decisions='))?.slice(12);
if (!CSV) { console.error('usage: node scripts/import-la21-newsletter.mjs --csv=<path> [--decisions=<json>] [--write]'); process.exit(1); }

const DECISIONS = DECISIONS_PATH ? JSON.parse(readFileSync(DECISIONS_PATH, 'utf8')) : {};

initializeApp({ projectId: 'bkaiser-org' });
const db = getFirestore();

const now = new Date();
const TODAY = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Zurich' }).format(now).replaceAll('-', '');

const norm = (e) => e.trim().toLowerCase();
const fullName = (f, l) => `${f ?? ''} ${l ?? ''}`.trim();
const addIdx = (idx, key, val) => (val ? `${idx}${idx ? ' ' : ''}${key}:${val}` : idx);
const personIndex = (p) => addIdx(addIdx(addIdx('', 'n', p.lastName), 'z', ''), 'fn', p.firstName);

// ── reference data ────────────────────────────────────────────────────────────────────
const group = (await db.collection('groups').doc(GROUP_KEY).get()).data();
if (!group || group.kind !== 'newsletter' || group.isArchived || !group.tenants?.includes(TENANT)) throw new Error('newsletter group not usable');
const GROUP_NAME = group.name;

const subs = await db.collection('newsletterSubscriptions').where('tenants', 'array-contains', TENANT).where('groupKey', '==', GROUP_KEY).get();
const subscribed = new Set(subs.docs.map((d) => d.data()).filter((s) => !s.isArchived && (s.dateOfExit ?? '') === '').map((s) => s.personKey));

const emailAddrs = await db.collection('addresses').where('addressChannel', '==', 'email').where('tenants', 'array-contains', TENANT).get();
const byEmail = new Map();   // normalised email -> Set(personKey)
for (const d of emailAddrs.docs) {
  const a = d.data();
  if (a.isArchived || !String(a.parentKey ?? '').startsWith(PERSON_PREFIX)) continue;
  const k = norm(a.email ?? '');
  if (!k) continue;
  if (!byEmail.has(k)) byEmail.set(k, new Set());
  byEmail.get(k).add(a.parentKey.slice(PERSON_PREFIX.length));
}
const personCache = new Map();
async function person(key) {
  if (!personCache.has(key)) {
    const s = await db.collection('persons').doc(key).get();
    personCache.set(key, s.exists && !s.data().isArchived ? s.data() : undefined);
  }
  return personCache.get(key);
}

function subscriptionDoc(personKey, personName) {
  return {
    tenants: [TENANT], isArchived: false,
    index: addIdx(addIdx('', 'n', personName), 'g', GROUP_NAME),
    personKey, personName, groupKey: GROUP_KEY, groupName: GROUP_NAME,
    dateOfEntry: TODAY, dateOfExit: '', source: 'import', formKey: '', confirmedAt: '',
    importOptinAt: '', importConfirmAt: '', prospectKey: '',
  };
}

const ops = [];   // { kind, run }
const report = { csvRows: 0, csvMatched: 0, csvCreated: 0, csvAmbiguous: [], nameDiffers: [], decidedExisting: [], decidedJoin: [], decidedWorkrel: [], orgMembers: 0, orgWithoutEmail: [], alreadySubscribed: 0, newSubscriptions: 0 };

function subscribe(personKey, personName) {
  if (subscribed.has(personKey)) { report.alreadySubscribed++; return; }
  subscribed.add(personKey);
  report.newSubscriptions++;
  ops.push((b) => b.create(db.collection('newsletterSubscriptions').doc(), subscriptionDoc(personKey, personName)));
}

// ── 1. CSV ────────────────────────────────────────────────────────────────────────────
// Unmatched rows that collide (same name in the tenant, or the email on a record outside it) need an
// explicit decision in --decisions=<json>; without one the script aborts instead of creating a duplicate.
const tenantPersons = await db.collection('persons').where('tenants', 'array-contains', TENANT).get();
const namesInTenant = new Set(tenantPersons.docs.filter((d) => !d.data().isArchived).map((d) => norm(fullName(d.data().firstName, d.data().lastName))));
const union = (a, b) => [...new Set([...(a ?? []), ...b])].sort();
const unresolved = [];

function emailAddressDoc(email, parentKey, ownerName, isFavorite) {
  return {
    addressChannel: 'email', addressChannelLabel: '', addressUsage: 'home', addressUsageLabel: '',
    email, isFavorite, isCc: false, isValidated: false, isArchived: false,
    tenants: PERSON_TENANTS, collectedBy: PERSON_TENANTS, parentKey,
    tags: '', notes: '', index: `n:${email} p:${parentKey} o:${ownerName}`,
  };
}

function createPerson(firstName, lastName, email) {
  const personRef = db.collection('persons').doc();
  const name = fullName(firstName, lastName);
  ops.push((b) => {
    b.create(personRef, {
      // PersonModel defaults; PrivacyUsage: 0 Public, 1 Restricted, 2 Protected
      firstName, lastName, tenants: PERSON_TENANTS, isArchived: false, tags: '', notes: '',
      gender: 'male', isDeceased: false, deathYear: '', accountTenants: [], isSystem: false, favZipCode: '', bexioId: '',
      usageImages: 0, usageDateOfBirth: 1, usageName: 1,
      usageEmail: 2, usagePostalAddress: 2, usagePhone: 2,   // newsletter-only person shares no contact data (R21)
      index: personIndex({ firstName, lastName }),
    });
    b.create(db.collection('addresses').doc(), emailAddressDoc(email, `${PERSON_PREFIX}${personRef.id}`, name, true));
  });
  report.csvCreated++;
  byEmail.set(email, new Set([personRef.id]));
  personCache.set(personRef.id, { firstName, lastName });
  return personRef.id;
}

const rows = readFileSync(CSV, 'utf8').split(/\r?\n/).filter((l) => l.trim()).map((l) => l.split(','));
for (const [first = '', last = '', mail = ''] of rows) {
  report.csvRows++;
  const firstName = first.trim(), lastName = last.trim(), email = norm(mail);
  const name = fullName(firstName, lastName);
  const live = [];
  for (const k of byEmail.get(email) ?? []) if (await person(k)) live.push(k);
  if (live.length > 0) {
    // prefer the person whose name matches; else the first one
    const same = [];
    for (const k of live) { const p = await person(k); if (norm(fullName(p.firstName, p.lastName)) === norm(name)) same.push(k); }
    const key = same[0] ?? live[0];
    const p = await person(key);
    if (live.length > 1) report.csvAmbiguous.push(`${name} → ${live.length} persons, took ${fullName(p.firstName, p.lastName)}`);
    else if (same.length === 0) report.nameDiffers.push(`${name} → ${fullName(p.firstName, p.lastName)}`);
    report.csvMatched++;
    subscribe(key, fullName(p.firstName, p.lastName));
    continue;
  }

  const ex = DECISIONS.existing?.[email];
  if (ex) {
    const p = await person(ex.personKey);
    if (!p) throw new Error(`decision: person ${ex.personKey} missing`);
    const pName = fullName(p.firstName, p.lastName);
    const personRef = db.collection('persons').doc(ex.personKey);
    ops.push((b) => {
      b.create(db.collection('addresses').doc(), emailAddressDoc(email, `${PERSON_PREFIX}${ex.personKey}`, pName, ex.favorite === true));
      if (ex.addPersonTenants?.length) b.update(personRef, { tenants: union(p.tenants, ex.addPersonTenants) });
    });
    report.decidedExisting.push(`${pName}: +email${ex.favorite ? ' (favorite)' : ''}${ex.addPersonTenants?.length ? ` +tenants ${ex.addPersonTenants}` : ''}`);
    subscribe(ex.personKey, pName);
    continue;
  }

  const jn = DECISIONS.join?.[email];
  if (jn) {
    const p = await person(jn.personKey);
    const aSnap = await db.collection('addresses').doc(jn.addressKey).get();
    const a = aSnap.data();
    if (!p || !a || a.parentKey !== `${PERSON_PREFIX}${jn.personKey}` || norm(a.email) !== email) throw new Error(`decision: join ${jn.personKey}/${jn.addressKey} does not fit`);
    const pName = fullName(p.firstName, p.lastName);
    ops.push((b) => {
      b.update(db.collection('persons').doc(jn.personKey), { tenants: union(p.tenants, [TENANT]) });
      // spec 1.193 join: tenants ∪ caller, collectedBy ∪ caller (legacy row without collectedBy = all its tenants)
      b.update(aSnap.ref, { tenants: union(a.tenants, [TENANT]), collectedBy: union(a.collectedBy ?? a.tenants, [TENANT]) });
    });
    report.decidedJoin.push(`${pName}: +${TENANT} on person and email`);
    subscribe(jn.personKey, pName);
    continue;
  }

  const cw = DECISIONS.createWithWorkrel?.[email];
  if (cw) {
    const org = (await db.collection('orgs').doc(cw.orgKey).get()).data();
    if (!org || org.isArchived) throw new Error(`decision: org ${cw.orgKey} missing`);
    const key = createPerson(firstName, lastName, email);
    const w = {
      tenants: cw.workrelTenants, isArchived: false, name: '', tags: '', notes: '',
      subjectKey: key, subjectName1: firstName, subjectName2: lastName, subjectModelType: 'person', subjectType: 'male',
      objectKey: cw.orgKey, objectName: org.name, objectType: org.type ?? 'association',
      type: 'employee', label: '', validFrom: TODAY, validTo: '99991231', price: 0, currency: 'CHF', periodicity: 'hourly', order: 1, state: 'active',
    };
    w.index = addIdx(addIdx(addIdx(addIdx('', 'sk', w.subjectKey), 'sn', `${firstName} ${lastName}`), 'ok', w.objectKey), 'on', w.objectName);
    ops.push((b) => b.create(db.collection('workrels').doc(), w));
    report.decidedWorkrel.push(`${name} → ${org.name} [${cw.workrelTenants}]`);
    subscribe(key, name);
    continue;
  }

  // no decision: refuse to create a likely duplicate
  if (namesInTenant.has(norm(name))) { unresolved.push(`${name}: same name already in ${TENANT}`); continue; }
  const elsewhere = await db.collection('addresses').where('addressChannel', '==', 'email').where('email', 'in', [...new Set([email, mail.trim()])]).get();
  if (elsewhere.docs.some((d) => !d.data().isArchived)) { unresolved.push(`${name}: email on a record outside ${TENANT}`); continue; }

  subscribe(createPerson(firstName, lastName, email), name);
}
if (unresolved.length) { console.error('Unresolved rows, add a decision:', unresolved); process.exit(2); }

// ── 2. org members ────────────────────────────────────────────────────────────────────
const mems = await db.collection('memberships').where('tenants', 'array-contains', TENANT).where('orgKey', '==', ORG_KEY).get();
const personsWithEmail = new Set([...byEmail.values()].flatMap((s) => [...s]));
const seen = new Set();
for (const d of mems.docs) {
  const m = d.data();
  if (m.isArchived || m.memberModelType !== 'person') continue;
  if (m.dateOfExit && m.dateOfExit < TODAY) continue;   // left already
  if (seen.has(m.memberKey)) continue;
  seen.add(m.memberKey);
  const p = await person(m.memberKey);
  if (!p) continue;
  report.orgMembers++;
  const name = fullName(p.firstName, p.lastName);
  if (!personsWithEmail.has(m.memberKey)) report.orgWithoutEmail.push(name);
  subscribe(m.memberKey, name);
}

console.log(JSON.stringify({ mode: WRITE ? 'WRITE' : 'DRY RUN', today: TODAY, ...report }, null, 2));

if (WRITE) {
  for (let i = 0; i < ops.length; i += 150) {
    const b = db.batch();
    ops.slice(i, i + 150).forEach((op) => op(b));
    await b.commit();
  }
  console.log(`committed ${ops.length} operations`);
}
