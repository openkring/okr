#!/usr/bin/env node
/**
 * ONE-TIME IMPORT (la21staefa, 2026-12-11) — the «Kommunikationsplanung LA21 2026» Google Sheet
 * (tab «📅 Jahresübersicht») into the calendar of the group Kommunikation.
 *
 *   node scripts/la21staefa/import-kommunikation.mjs <sheet.csv> [--apply]
 *
 * <sheet.csv> = the tab exported as CSV (Datei → Herunterladen → CSV). Dry run by default.
 *
 * Every dated row becomes a full-day calevent in `la21staefa_kommunikation`. When the row names a
 * group (Verantwortlich, Medium / Anlass or Thema — e.g. SMäRT, KISS, StäfNet/fürenand.ch), the
 * event is also put into that group's calendar. A row whose event ALREADY exists in that group's
 * calendar (same date, similar name) is not duplicated: the existing event gets the Kommunikation
 * calendar added instead. Two «Datum offen» rows are linked to the real event by hand (RELINK).
 *
 * Werbung rows are named «Einsendeschluss <Medium>» (the sheet's date is always the deadline),
 * newsletters «Newsletter <Ausgabe>». «Datum offen» → state 'provisional'. Not public: the events
 * carry no 'public' calendar. Rows without a date are reported and skipped.
 *
 * Idempotent: new events get a deterministic id (`la21komm-<date>-<slug>`) and are created only once.
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const TENANT = 'la21staefa';
const KOMM = 'la21staefa_kommunikation';
const apply = process.argv.includes('--apply');

/** Group calendar keys, recognised by name in Verantwortlich / Medium / Thema. */
const GROUPS = [
  [/reparatur/i, 'la21staefa_reparaturcafest'],
  [/sm[äa]rt/i, 'la21staefa_smart'],
  [/zukunftsb[üu]ro/i, 'la21staefa_zukunftsburosta'],
  [/st[äa]fnet|f[üu]renand/i, 'la21staefa_stafnet'],
  [/\bkiss/i, 'la21staefa_kissstafa'],
  [/\boase\b/i, 'la21staefa_oasekirchbuhl'],
  [/lokal\s*[&+]\s*fair/i, 'la21staefa_lokalfair'],
  [/qatira/i, 'la21staefa_qatira'],
  [/btvz|bauteile/i, 'la21staefa_btvzbauteilezur'],
  [/gut wohnen/i, 'la21staefa_gutwohneninstaf'],
  [/begegnung/i, 'la21staefa_begegnungintegr'],
  [/bau und energie/i, 'la21staefa_bauundenergie'],
  [/\bvorstand\b/i, 'la21staefa_vorstand'],
];
/** «Datum offen» rows whose real date is already in the group calendar: sheet date|name → real date. */
const RELINK = {
  '20260501|Koffersmärt': '20260509',
  '20260801|Oase Kirchbühl, Tag der offenen Tore': '20260912',
};

function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

/** dd.mm.yyyy or d.m.yy → yyyymmdd, '' when not a date. */
function storeDate(s) {
  const m = /^(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4})$/.exec(s.trim());
  if (!m) return '';
  const y = m[3].length === 2 ? `20${m[3]}` : m[3];
  return `${y}${m[2].padStart(2, '0')}${m[1].padStart(2, '0')}`;
}

/** «12. & 13. September 2026» / «26.-28.09.2026» → inclusive endDate in the start's month, else ''. */
function endDateOf(start, detail) {
  const m = /^(\d{1,2})\.\s*(?:&|-)\s*(\d{1,2})\./.exec(detail.trim());
  if (!m || Number(m[1]) !== Number(start.slice(6))) return '';
  return Number(m[2]) > Number(m[1]) ? `${start.slice(0, 6)}${m[2].padStart(2, '0')}` : '';
}

const norm = (s) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9 ]/g, ' ');
const STOP = new Set(['stafa', 'stafner', '2025', '2026', 'start', 'feier', 'tag', 'tage']);
function similar(a, b) {
  const compactB = norm(b).replace(/ /g, '');
  const compactA = norm(a).replace(/ /g, '');
  const hit = (tokens, compact) => tokens.some((t) => t.length >= 4 && !STOP.has(t) && compact.includes(t));
  return hit(norm(a).split(/\s+/), compactB) || hit(norm(b).split(/\s+/), compactA) || compactA.includes(compactB) || compactB.includes(compactA);
}
const slug = (s) => norm(s).trim().replace(/\s+/g, '-').slice(0, 40);

function groupsOf(row) {
  const [, , , medium, , resp, topic] = row;
  const fields = [medium, topic, / oder /i.test(resp) ? '' : resp];
  return [...new Set(GROUPS.filter(([re]) => fields.some((f) => re.test(f))).map(([, key]) => key))];
}

async function main() {
  const file = process.argv.slice(2).find((a) => !a.startsWith('--'));
  if (!file) throw new Error('Usage: node scripts/la21staefa/import-kommunikation.mjs <sheet.csv> [--apply]');
  const rows = parseCsv(readFileSync(resolve(file), 'utf8')).slice(2);

  const { getApps, initializeApp } = await import('firebase-admin/app');
  const { getFirestore, FieldValue } = await import('firebase-admin/firestore');
  if (!getApps().length) initializeApp({ projectId: 'bkaiser-org' });
  const db = getFirestore();
  const existing = (await db.collection('calevents').where('tenants', 'array-contains', TENANT).get()).docs
    .filter((d) => !d.get('isArchived'));

  console.log(`${apply ? 'APPLY' : 'DRY RUN'} — ${TENANT} Kommunikationsplanung → ${KOMM}\n`);
  let created = 0, linked = 0, skipped = 0;
  for (const row of rows) {
    const [rawDate, , kind, medium, detail, resp, topic, notes] = row.map((c) => (c ?? '').trim());
    if (!medium) continue; // month separator rows
    const date = storeDate(rawDate);
    if (!date) { console.log(`  ⚠ ohne Datum, übersprungen: ${medium} (${detail})`); skipped++; continue; }

    const isAd = /werbung/i.test(kind);
    const name = /^newsletter$/i.test(medium) ? `Newsletter ${detail}` : isAd ? `Einsendeschluss ${medium}` : medium;
    const groups = groupsOf(row.map((c) => (c ?? '').trim()));
    const endDate = isAd ? '' : endDateOf(date, detail);

    // already in a group calendar? → add Kommunikation to that event instead of duplicating it
    const target = RELINK[`${date}|${medium}`];
    const last = endDate || date;
    const matches = existing.filter((d) => {
      const sd = d.get('startDate');
      const cals = d.get('calendars') ?? [];
      if (target) return sd === target && groups.some((g) => cals.includes(g));
      return sd >= date && sd <= last && groups.some((g) => cals.includes(g)) && similar(medium, d.get('name'));
    });
    if (matches.length > 0) {
      for (const m of matches) {
        const has = (m.get('calendars') ?? []).includes(KOMM);
        console.log(`  ${has ? '=' : '~'} ${date} ${name}  →  bestehend ${m.get('startDate')} «${m.get('name')}» [${m.get('calendars')}]`);
        if (!has) { linked++; if (apply) await m.ref.update({ calendars: FieldValue.arrayUnion(KOMM) }); }
      }
      continue;
    }

    const description = [
      detail && `Ausgabe / Detail: ${detail}`,
      resp && `Verantwortlich: ${resp}`,
      topic && `Thema / Inhalt: ${topic}`,
      notes && `Notizen: ${notes}`,
    ].filter(Boolean).join('\n');
    const id = `la21komm-${date}-${slug(name)}`;
    const calendars = [KOMM, ...groups];
    console.log(`  + ${date}${endDate ? `–${endDate}` : ''} ${name.padEnd(52)} [${calendars.join(', ')}]${/datum offen/i.test(notes) ? ' (provisorisch)' : ''}`);
    if (apply) {
      const ref = db.collection('calevents').doc(id);
      if ((await ref.get()).exists) { console.log('      (existiert schon)'); continue; }
      await ref.create({
        name, description, type: isAd ? 'Werbung' : 'Anlass', startDate: date, startTime: '', fullDay: true,
        durationMinutes: 1440, endDate, periodicity: 'once', repeatUntilDate: '', seriesId: '', locations: [],
        calendars, url: '', urlLabel: '', state: /datum offen/i.test(notes) ? 'provisional' : 'definitive',
        tenants: [TENANT], isArchived: false, tags: '', index: `n:${name.toLowerCase()}`, attendees: [],
        responsiblePersons: [], maxAttendees: 0, notifyOnAnswer: false, commentNotify: 'default', cancelMessage: '',
        isLocked: false, columnLabel: '', pollMultiSelect: false, activityCount: 0, lastActivityAt: '', courseKey: '',
        attendance: {}, isOnlineMeeting: false,
      });
    }
    created++;
  }
  console.log(`\n${created} neu, ${linked} bestehende ergänzt, ${skipped} ohne Datum.`);
  console.log(apply ? 'Done.' : 'Dry run — nothing written. Re-run with --apply.');
}

main().catch((e) => { console.error(e); process.exit(1); });
