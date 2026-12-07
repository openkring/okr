#!/usr/bin/env node
/**
 * Imports the la21staefa member/contact list (CSV export, 2026-12-06) into the tenants la21staefa and bka:
 * persons, their email/phone/postal addresses, la21staefa org memberships and couple households.
 *
 *   node scripts/la21staefa/import-members-csv.mjs --csv <file.csv> [--overrides <file.json>] [--write]
 *
 * CSV columns: Name,Vorname,Adresse,PLZ Gemeinde,E-Mail,2. E-Mail,Telefon,Mitglied,Paar/Familie,Eintritt
 * The file holds personal data and is NOT part of the repository.
 *
 * Rules (owner, 2026-12-06):
 *  - No duplicate persons. A CSV row reuses an existing person when name AND email agree, when the name matches a
 *    la21staefa person (the earlier website import), or when the overrides file says so (cross-tenant matches checked by
 *    hand against the stored addresses). Any other name match blocks the run until it is decided in the overrides file.
 *    Rows repeated inside the CSV (same name + email) are folded into one person; the member row wins.
 *  - Reused persons gain the tenants la21staefa and bka. No duplicate addresses: a value the person already holds
 *    (same identity as addressIdentity in shared-util-core) gains the two tenants; only new values are created.
 *    A different postal address becomes the favourite, the old one stays as a non-favourite (CSV is current).
 *  - Phones as «+41 nn nnn nnnn»; foreign numbers are kept as written.
 *  - Mitglied TRUE → org membership in la21staefa, dateOfEntry = Eintritt (year only → yyyy0101). A Paar/Familie key
 *    joins two persons into a household (type family, first person pays); the first gets category «family», the
 *    second «family-member». An existing la21staefa membership is updated, never duplicated.
 *  - gender is left '' (never guessed from the name).
 *  - Dry run by default. Re-runnable: a second run finds everything and writes nothing new.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const rootRequire = createRequire(join(ROOT, 'package.json'));
const T = 'la21staefa';
const TENANTS = [T, 'bka'];
const ORG = { key: 'la21staefa', name: 'Lokale Agenda 21 Stäfa' };
const NOTE = 'Import Mitgliederliste la21staefa (2026-12-06)';
const ABBR = { active: 'E', family: 'F', 'family-member': 'FM' };

/**
 * Per-row decisions live in a private JSON file next to the CSV (they name people), passed with --overrides:
 *   { "<CSV line number, header = 1>": { "key": "<personKey>" } | { "action": "new" | "skip" } | { "swap": true }, … }
 * `key` reuses that person, `new` forces a new person, `skip` drops the row, `swap` exchanges first and last name.
 * Any other field (e.g. a `note` on why) is ignored.
 */
export function parseOverrides(json) {
  const out = {};
  for (const [line, o] of Object.entries(JSON.parse(json))) out[line] = o.action ?? (o.key ? { key: o.key } : { swap: !!o.swap });
  return out;
}

/** zip codes for rows that give only the place */
export const ZIP_OF_CITY = {
  'stäfa': '8712', uerikon: '8713', meilen: '8706', 'männedorf': '8708', 'uetikon a. s.': '8707', bubikon: '8608', 'mönchaltorf': '8617',
};
const CITY_NAME = { 'uetikon a. s.': 'Uetikon am See' };

export const fold = (s) => String(s ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/[^a-z]/g, '');

/** a Swiss number as «+41 nn nnn nnnn»; a foreign one (+49 …) trimmed as written; '' for nothing */
export function formatPhone(raw) {
  const s = String(raw ?? '').replace(/ /g, ' ').trim();
  if (!s) return '';
  const digits = s.replace(/[^\d+]/g, '');
  const m = /^(?:\+41|0041|0)(\d{9})$/.exec(digits);
  if (!m) return s.replace(/\s+/g, ' ');
  const n = m[1];
  return `+41 ${n.slice(0, 2)} ${n.slice(2, 5)} ${n.slice(5)}`;
}

/** comparable phone: digits in international form (+41…) */
export function phoneId(raw) {
  const d = String(raw ?? '').replace(/[^\d+]/g, '').replace(/^00/, '+');
  if (d.replace(/\D/g, '').length < 7) return '';
  return d.startsWith('+') ? d : d.replace(/^0/, '+41');
}

/** same normalisation as postalKey in shared-util-core (country left out: legacy rows lack it) */
export function postalId(streetName, streetNumber, zipCode) {
  const street = String(streetName ?? '').toLowerCase().replace(/strasse/g, 'str').replace(/[\s.]/g, '');
  return street ? [street, String(streetNumber ?? '').toLowerCase().replace(/\s/g, ''), String(zipCode ?? '').trim()].join('|') : '';
}

const streetCore = (s) => fold(String(s ?? '').toLowerCase().replace(/strasse|str\.?$/g, ''));

function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  }
  return d[a.length][b.length];
}

/** the same place despite spelling: same zip and number, street equal up to «strasse» and a typo or two
 * («Muster 12» = «Musterstrasse 12», «Beispilweg 19b» = «Beispielweg 19B») */
export function samePostal(a, b) {
  if (String(a.zipCode ?? '').replace(/\D/g, '') !== String(b.zipCode ?? '').replace(/\D/g, '')) return false;
  if (String(a.streetNumber ?? '').toLowerCase().replace(/\s/g, '') !== String(b.streetNumber ?? '').toLowerCase().replace(/\s/g, '')) return false;
  const x = streetCore(a.streetName); const y = streetCore(b.streetName);
  return x.length > 0 && y.length > 0 && editDistance(x, y) <= 2;
}

/** «Dorfstr. 73» → { streetName: 'Dorfstr.', streetNumber: '73' } */
export function splitStreet(raw) {
  const s = String(raw ?? '').trim();
  const m = /^(.*?[A-Za-zÀ-ÿ.])\s*(\d+\s?[a-zA-Z]?)$/.exec(s);
  return m ? { streetName: m[1], streetNumber: m[2].replace(/\s/g, '') } : { streetName: s, streetNumber: '' };
}

/** «8712 Stäfa» / «Stäfa» → { zipCode, city } */
export function splitPlace(raw) {
  const s = String(raw ?? '').trim();
  const m = /^(\d{4})\s+(.*)$/.exec(s);
  if (m) return { zipCode: m[1], city: m[2].trim() };
  const k = s.toLowerCase();
  return { zipCode: ZIP_OF_CITY[k] ?? '', city: CITY_NAME[k] ?? s };
}

/** minimal CSV parser (quoted fields allowed) → array of objects keyed by header, with `line` */
export function parseCsv(text) {
  const rows = []; let row = []; let cell = ''; let q = false;
  const src = text.replace(/^﻿/, '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) {
      if (c === '"' && src[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [head, ...body] = rows;
  return body.map((r, i) => ({ line: i + 2, ...Object.fromEntries(head.map((h, j) => [h.trim(), String(r[j] ?? '').replace(/ /g, ' ').trim()])) }))
    .filter((r) => r.Name || r.Vorname);
}

/** one entry per real person: rows with the same name and email are folded, the member row wins */
export function toEntries(rows, overrides = {}) {
  const out = []; const byId = new Map();
  for (const r of rows) {
    const o = overrides[r.line];
    if (o === 'skip') continue;
    let [lastName, firstName] = [r.Name, r.Vorname];
    if (o?.swap) [lastName, firstName] = [firstName, lastName];
    const email = r['E-Mail'].toLowerCase();
    const e = {
      lines: [r.line], lastName, firstName, emails: [email, r['2. E-Mail'].toLowerCase()].filter(Boolean),
      phone: formatPhone(r.Telefon), street: r.Adresse, place: r['PLZ Gemeinde'], isMember: r.Mitglied.toUpperCase() === 'TRUE',
      pair: r['Paar/Familie'].trim().toLowerCase(), year: r.Eintritt.trim(), override: o,
    };
    const id = `${fold(lastName)}|${fold(firstName)}|${email}`;
    const prev = o === 'new' ? undefined : byId.get(id);
    if (!prev) { byId.set(id, e); out.push(e); continue; }
    prev.lines.push(r.line);
    for (const m of e.emails) if (!prev.emails.includes(m)) prev.emails.push(m);
    prev.phone ||= e.phone;
    if (!prev.street) { prev.street = e.street; prev.place = e.place; }
    if (e.isMember && !prev.isMember) Object.assign(prev, { isMember: true, pair: e.pair, year: e.year });
    prev.override ||= o;
  }
  return out;
}

const addressRow = (parentKey, label, over) => ({
  addressChannel: 'email', addressChannelLabel: '', addressUsage: 'home', addressUsageLabel: '', email: '', phone: '', iban: '',
  ssn: '', dob: '', dod: '', streetName: '', streetNumber: '', addressValue2: '', zipCode: '', city: '', countryCode: '',
  locationKey: '', validFrom: '', validTo: '', url: '', isFavorite: false, isCc: false, isValidated: false, isArchived: false,
  tags: '', notes: NOTE, tenants: [...TENANTS], collectedBy: [...TENANTS], parentKey, index: `p:${parentKey} o:${label}`, ...over,
});

const idOf = (a) => {
  if (a.addressChannel === 'email') return `email|${String(a.email ?? '').trim().toLowerCase()}`;
  if (a.addressChannel === 'phone') return `phone|${phoneId(a.phone)}`;
  if (a.addressChannel === 'postal') return `postal|${postalId(a.streetName, a.streetNumber, a.zipCode)}`;
  return '';
};

async function main() {
  const i = process.argv.indexOf('--csv');
  if (i < 0) throw new Error('Usage: node scripts/la21staefa/import-members-csv.mjs --csv <file.csv> [--overrides <file.json>] [--write]');
  const write = process.argv.includes('--write');
  const j = process.argv.indexOf('--overrides');
  const overrides = j < 0 ? {} : parseOverrides(readFileSync(resolve(process.argv[j + 1]), 'utf8'));
  const entries = toEntries(parseCsv(readFileSync(resolve(process.argv[i + 1]), 'utf8')), overrides);

  const { getApps, initializeApp } = rootRequire('firebase-admin/app');
  const { FieldValue, getFirestore } = rootRequire('firebase-admin/firestore');
  if (!getApps().length) initializeApp({ projectId: 'bkaiser-org' });
  const db = getFirestore();
  const act = write ? 'create ' : 'would create ';
  const upd = write ? 'update ' : 'would update ';

  // ---- directory ----
  const persons = new Map();
  (await db.collection('persons').get()).forEach((d) => { if (!d.get('isArchived')) persons.set(d.id, d.data()); });
  const byName = new Map();
  for (const [k, p] of persons) { const n = `${fold(p.lastName)}|${fold(p.firstName)}`; byName.set(n, [...(byName.get(n) ?? []), k]); }
  const emailOwners = new Map();
  (await db.collection('addresses').where('addressChannel', '==', 'email').get()).forEach((d) => {
    if (d.get('isArchived')) return;
    const e = String(d.get('email') ?? '').trim().toLowerCase(); const k = String(d.get('parentKey')).replace(/^person\./, '');
    if (e && persons.has(k)) emailOwners.set(e, [...new Set([...(emailOwners.get(e) ?? []), k])]);
  });

  // ---- 1. resolve every entry to a person (or 'new'); stop on anything undecided ----
  const blockers = [];
  for (const e of entries) {
    const label = `${e.firstName} ${e.lastName} (Zeile ${e.lines.join('+')})`;
    if (e.override?.key) { if (!persons.has(e.override.key)) blockers.push(`${label}: override ${e.override.key} not found`); e.key = e.override.key; continue; }
    if (e.override === 'new') {
      // forced new: only a person this import created earlier (same name + import note + email) is reused
      const mine = (byName.get(`${fold(e.lastName)}|${fold(e.firstName)}`) ?? [])
        .filter((k) => persons.get(k).notes === NOTE && e.emails.some((m) => (emailOwners.get(m) ?? []).includes(k)));
      e.key = mine.length === 1 ? mine[0] : '';
      continue;
    }
    const named = byName.get(`${fold(e.lastName)}|${fold(e.firstName)}`) ?? [];
    const mailed = e.emails.flatMap((m) => emailOwners.get(m) ?? []);
    const both = named.filter((k) => mailed.includes(k));
    const local = named.filter((k) => persons.get(k).tenants?.includes(T));
    if (both.length === 1) e.key = both[0];
    else if (both.length === 0 && named.length === 1 && local.length === 1) e.key = local[0];
    else if (named.length === 0) e.key = '';
    else blockers.push(`${label}: name matches ${named.join(', ')} — decide in the overrides file`);
    if (e.key === '' && mailed.length) console.log(`  note ${label}: email also on ${[...new Set(mailed)].join(', ')} (different name) → new person`);
  }
  const usedTwice = entries.filter((e) => e.key).map((e) => e.key).filter((k, j, a) => a.indexOf(k) !== j);
  for (const k of usedTwice) blockers.push(`person ${k} matched by more than one entry`);
  if (blockers.length) { console.log(`\nBLOCKED:\n  ${blockers.join('\n  ')}`); process.exit(2); }

  // ---- 2. persons ----
  let nNew = 0; let nReused = 0; let nAddr = 0; let nAddrTenant = 0; let nDemoted = 0;
  for (const e of entries) {
    const place = splitPlace(e.place);
    if (e.key) {
      nReused++;
      const p = persons.get(e.key);
      const missing = TENANTS.filter((t) => !(p.tenants ?? []).includes(t));
      console.log(`reuse  ${e.firstName} ${e.lastName} → ${e.key} (${p.firstName} ${p.lastName} ${p.tenants.join('/')})${missing.length ? ` + ${missing.join(',')}` : ''}`);
      if (missing.length && write) await db.doc(`persons/${e.key}`).update({ tenants: FieldValue.arrayUnion(...missing) });
    } else {
      nNew++;
      const ref = db.collection('persons').doc();
      e.key = ref.id;
      console.log(`${act}person ${e.firstName} ${e.lastName}`);
      if (write) {
        await ref.create({
          firstName: e.firstName, lastName: e.lastName, gender: '', nickname: '', maidenName: '', title: '', isArchived: false, tags: '',
          isDeceased: false, deathYear: '', accountTenants: [], isSystem: false, bexioId: '', favZipCode: '', notes: NOTE,
          usageImages: 0, usageDateOfBirth: 1, usagePostalAddress: 1, usageEmail: 1, usagePhone: 1, usageName: 1,
          tenants: [...TENANTS], index: `n:${e.lastName}${place.zipCode ? ` z:${place.zipCode}` : ''} fn:${e.firstName}`,
        });
      }
    }

    // ---- 3. addresses: reuse identical values, create the rest ----
    const parentKey = `person.${e.key}`;
    const label = `${e.firstName} ${e.lastName}`;
    const live = (await db.collection('addresses').where('parentKey', '==', parentKey).get()).docs.filter((d) => !d.get('isArchived'));
    const have = new Map(live.map((d) => [idOf(d.data()), d]));
    const favOf = (ch) => live.filter((d) => d.get('addressChannel') === ch && d.get('isFavorite'));
    const wanted = [];
    e.emails.forEach((email) => wanted.push({ addressChannel: 'email', email }));
    if (e.phone) wanted.push({ addressChannel: 'phone', phone: e.phone });
    if (e.street && place.city) wanted.push({ addressChannel: 'postal', ...splitStreet(e.street), ...place, countryCode: 'CH' });

    for (const w of wanted) {
      const hit = have.get(idOf(w))
        ?? (w.addressChannel === 'postal' ? live.find((d) => d.get('addressChannel') === 'postal' && samePostal(d.data(), w)) : undefined);
      if (hit) {
        const add = TENANTS.filter((t) => !(hit.get('tenants') ?? []).includes(t));
        if (add.length) {
          nAddrTenant++;
          console.log(`  ${upd}address ${w.addressChannel} ${hit.id} + ${add.join(',')}`);
          if (write) await hit.ref.update({ tenants: FieldValue.arrayUnion(...add), collectedBy: FieldValue.arrayUnion(...TENANTS) });
        }
        continue;
      }
      const sameChannel = wanted.filter((x) => x.addressChannel === w.addressChannel);
      const firstOfChannel = sameChannel[0] === w;
      const fav = favOf(w.addressChannel);
      // postal: the CSV is current → it becomes the favourite; email/phone: favourite only when the person has none
      const isFavorite = firstOfChannel && (w.addressChannel === 'postal' || fav.length === 0);
      if (isFavorite && w.addressChannel === 'postal') {
        for (const d of fav) {
          nDemoted++;
          console.log(`  ${upd}address postal ${d.id} (${d.get('streetName')} ${d.get('streetNumber')} ${d.get('zipCode')}) → no longer favourite`);
          if (write) await d.ref.update({ isFavorite: false });
        }
      }
      nAddr++;
      const shown = w.email ?? w.phone ?? `${w.streetName} ${w.streetNumber}, ${w.zipCode} ${w.city}`;
      console.log(`  ${act}address ${w.addressChannel} ${shown}${isFavorite ? ' ★' : ''}`);
      if (write) {
        const ref = db.collection('addresses').doc();
        await ref.create(addressRow(parentKey, label, { ...w, isFavorite }));
        have.set(idOf(w), await ref.get());
      }
    }
  }

  // ---- 4. households for Paar/Familie ----
  const pairs = new Map();
  for (const e of entries) if (e.isMember && e.pair) pairs.set(e.pair, [...(pairs.get(e.pair) ?? []), e]);
  const households = (await db.collection('households').where('tenants', 'array-contains', T).get()).docs.filter((d) => !d.get('isArchived'));
  let nHh = 0;
  for (const [pair, members] of pairs) {
    if (members.length < 2) { console.log(`  ⚠ Paar/Familie «${pair}» has only ${members.length} member — single membership`); members.forEach((m) => { m.pair = ''; }); continue; }
    members.forEach((m, j) => { m.category = j === 0 ? 'family' : 'family-member'; });
    const keys = members.map((m) => m.key);
    const lastNames = [...new Set(members.map((m) => m.lastName))];
    const name = lastNames.length === 1 ? `Familie ${lastNames[0]}` : lastNames.join(' & ');
    const existing = households.find((d) => keys.some((k) => (d.get('memberKeys') ?? []).includes(k)));
    if (existing) { console.log(`kept   household ${existing.get('name')} (${existing.id})`); continue; }
    nHh++;
    console.log(`${act}household ${name}: ${members.map((m) => `${m.firstName} ${m.lastName}`).join(', ')}`);
    if (write) {
      await db.collection('households').doc().create({
        name, type: 'family', memberKeys: keys, payerKey: keys[0], contactKey: keys[0], bundle: { post: true, email: false, inApp: false },
        tenants: [T], isArchived: false, tags: '', notes: NOTE, index: `n:${name}`,
      });
    }
  }

  // ---- 5. memberships ----
  const current = new Map();
  (await db.collection('memberships').where('orgKey', '==', ORG.key).get()).forEach((d) => {
    if (!d.get('isArchived') && d.get('memberModelType') === 'person') current.set(d.get('memberKey'), d);
  });
  let nMem = 0; let nMemUpd = 0;
  for (const e of entries.filter((x) => x.isMember)) {
    const category = e.category ?? 'active';
    const year = /^\d{4}$/.test(e.year) ? e.year : '';
    if (!year) console.log(`  ⚠ ${e.firstName} ${e.lastName}: no Eintritt year — dateOfEntry today`);
    const dateOfEntry = year ? `${year}0101` : new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const relLog = `${dateOfEntry}:${ABBR[category]}`;
    const prev = current.get(e.key);
    if (prev) {
      // An exact entry date (set later from eintritte.csv) is kept; the CSV only carries the year.
      const sameEntry = prev.get('dateOfEntry') === dateOfEntry || (year && prev.get('dateOfEntry') !== `${year}0101`);
      if (sameEntry && prev.get('category') === category) continue;
      nMemUpd++;
      console.log(`${upd}membership ${e.firstName} ${e.lastName}: ${prev.get('category')} ${prev.get('dateOfEntry')} → ${category} ${dateOfEntry}`);
      if (write) await prev.ref.update({ dateOfEntry, category, relLog });
      continue;
    }
    nMem++;
    const p = persons.get(e.key);
    const zip = splitPlace(e.place).zipCode || p?.favZipCode || '';
    console.log(`${act}membership ${e.firstName} ${e.lastName} ${category} ${dateOfEntry}`);
    if (write) {
      const firstName = p?.firstName ?? e.firstName; const lastName = p?.lastName ?? e.lastName;
      await db.collection('memberships').doc().create({
        tenants: [T], isArchived: false, tags: '', notes: NOTE,
        index: `mn:${firstName} ${lastName} mk:${e.key} ok:${ORG.key} on:${ORG.name}`,
        memberKey: e.key, memberName1: firstName, memberName2: lastName, memberModelType: 'person', memberType: p?.gender ?? '',
        memberNickName: p?.nickname ?? '', memberAbbreviation: '', memberBirthYear: '', memberIsDeceased: false, memberDeathYear: '',
        memberZipCode: zip, memberBexioId: p?.bexioId ?? '', memberId: '',
        orgKey: ORG.key, orgName: ORG.name, orgModelType: 'org',
        dateOfEntry, dateOfExit: '99991231', category, state: 'active', orgFunction: '',
        order: 1, relLog, relIsLast: true, rebate: 0, rebateReason: 'none', isOptedOut: false,
      });
    }
  }

  console.log(`\nentries ${entries.length} · persons ${nNew} new, ${nReused} reused · addresses ${nAddr} new, ${nAddrTenant} gained tenants, ${nDemoted} postal demoted`);
  console.log(`households ${nHh} · memberships ${nMem} new, ${nMemUpd} updated`);
  if (!write) console.log('Dry run: nothing written. Add --write.');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch((err) => { console.error(err.stack ?? String(err)); process.exit(1); });
}
