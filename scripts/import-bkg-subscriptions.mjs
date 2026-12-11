/**
 * One-off: imports the bkaiser subscription list (CSV export, 2026-12-10) as subscription contracts
 * of tenant bkg. One contract per CSV row; internal party = the bkaiser GmbH org.
 *
 * CSV columns (two header rows): Product Name, URL, Tenant, Status, Plan, Kunden Nummer,
 * Billing per year, per month, currency, period, Zahlungsmethode, Kündigung Datum, Kündigung Art,
 * validFrom, validTo, Notes.
 *
 * Mapping:
 *   Status gekündigt + validTo in the future → noticeGiven (effectiveEndDate = validTo)
 *   Status gekündigt + validTo past          → ended
 *   anything else (ongoing, upgraden, teilweise künden) → active; a dated validTo renews yearly
 *   period month → value = per year / 12, billingCycle monthly; else per year, yearly
 *
 * Idempotent: doc ids are `sub_bkg_<slug>`; existing docs are reported and left alone.
 *
 * Run with:  node scripts/import-bkg-subscriptions.mjs <file.csv>            (dry run, the default)
 *            node scripts/import-bkg-subscriptions.mjs <file.csv> --apply
 * Requires:  gcloud auth application-default login
 */
import { readFileSync } from 'node:fs';
import { initializeApp, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const PROJECT_ID = 'bkaiser-org';
const TENANT_ID = 'bkg';
const OWN_ORG_KEY = 'DIVsVOA0fXfrLDLY3m5y'; // bkaiser GmbH

const csvPath = process.argv.slice(2).find((a) => !a.startsWith('--'));
const APPLY = process.argv.includes('--apply');
if (!csvPath) { console.error('usage: node scripts/import-bkg-subscriptions.mjs <file.csv> [--apply]'); process.exit(1); }

function parseCsv(text) {
  const rows = []; let row = []; let cell = ''; let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}

/** '14.10.2025' → '20251014'; anything else → ''. */
function storeDate(s) {
  const m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec((s ?? '').trim());
  return m ? `${m[3]}${m[2].padStart(2, '0')}${m[1].padStart(2, '0')}` : '';
}

const amount = (s) => Number(String(s ?? '').replace(/['\s]/g, '')) || 0;
const slug = (s) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

function addMonths(d, n) {
  const y = Number(d.slice(0, 4)); const m = Number(d.slice(4, 6)) - 1 + n; const day = Number(d.slice(6, 8));
  const t = new Date(Date.UTC(y + Math.floor(m / 12), ((m % 12) + 12) % 12, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  return `${t.getUTCFullYear()}${String(t.getUTCMonth() + 1).padStart(2, '0')}${String(Math.min(day, last)).padStart(2, '0')}`;
}

/** Same result as computeNextDeadline (libs/business/contract/util) for contracts without notice terms or loans. */
function nextDeadline(c, today) {
  if (c.state === 'noticeGiven') return c.effectiveEndDate >= today ? { date: c.effectiveEndDate, kind: 'end' } : { date: '', kind: '' };
  if (c.state !== 'active' || !c.endDate) return { date: '', kind: '' };
  if (c.autoRenewMonths > 0) {
    let end = c.endDate;
    for (let i = 0; i < 1200 && end < today; i++) end = addMonths(end, c.autoRenewMonths);
    return { date: end, kind: 'notice' };
  }
  return c.endDate >= today ? { date: c.endDate, kind: 'end' } : { date: '', kind: '' };
}

function buildContract(r, ownOrg, today) {
  const [name, url, , status, plan, customerNo, perYear, , currency, period, payment, noticeDate, noticeKind, validFrom, validTo, notes] = r.map((c) => (c ?? '').trim());
  const monthly = period.toLowerCase() === 'month';
  const yearMinor = Math.round(amount(perYear) * 100);
  const endDate = storeDate(validTo);
  const cancelled = status.toLowerCase() === 'gekündigt';
  const state = cancelled ? (endDate && endDate < today ? 'ended' : 'noticeGiven') : 'active';
  const parties = [{ role: 'internal', avatar: ownOrg }];
  const noteLines = [
    notes,
    status && !['ongoing', 'gekündigt'].includes(status.toLowerCase()) ? `Status: ${status}` : '',
    payment ? `Zahlung: ${payment}` : '',
    noticeKind ? `Kündigung: ${noticeKind}` : '',
    validTo && !endDate ? `Laufzeit: ${validTo}` : '',
  ].filter(Boolean);
  const c = {
    tenants: [TENANT_ID], isArchived: false, tags: '', name, notes: noteLines.join('\n'),
    contractType: 'subscription', contractNumber: customerNo, state,
    parties, partyPersonKeys: [],
    signingDate: '', startDate: storeDate(validFrom), endDate,
    autoRenewMonths: !cancelled && endDate ? 12 : 0,
    noticeGivenDate: cancelled ? storeDate(noticeDate) : '',
    noticeGivenBy: cancelled ? 'us' : '',
    effectiveEndDate: cancelled ? endDate : '',
    reminderLeadDays: [], remindersSent: [],
    billingCycle: monthly ? 'monthly' : 'yearly',
    confidentiality: 'internal', isStrictlyConfidential: false,
    documents: [], abstract: '', abstractSource: '',
    subscription: {
      plan, segment: 'operational', costSource: 'manual', sourceAccountId: '',
      billingUrl: url ? `https://${url.toLowerCase()}` : '', processorKey: '', dpaUrl: '', paymentAccountKey: '',
    },
    billKeys: [], sourceRef: '',
  };
  if (yearMinor > 0 || amount(perYear) === 0) {
    c.value = { amount: monthly ? Math.round(yearMinor / 12) : yearMinor, currency: currency || 'CHF', periodicity: monthly ? 'monthly' : 'yearly' };
  }
  const next = nextDeadline(c, today);
  c.nextDeadline = next.date; c.nextDeadlineKind = next.kind;
  c.index = `n:${name} t:subscription nr:${customerNo} p:${ownOrg.name2}`;
  return { id: `sub_${TENANT_ID}_${slug(`${name} ${plan}`)}`.slice(0, 80), contract: c };
}

if (!getApps().length) initializeApp({ projectId: PROJECT_ID });
const db = getFirestore();
const d = new Date();
const today = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;

const ownOrgSnap = await db.collection('orgs').doc(OWN_ORG_KEY).get();
if (!ownOrgSnap.exists) throw new Error(`org ${OWN_ORG_KEY} not found`);
const ownOrg = { key: OWN_ORG_KEY, name1: '', name2: String(ownOrgSnap.get('name')), modelType: 'org', type: '', subType: '', label: '' };

const rows = parseCsv(readFileSync(csvPath, 'utf8')).slice(2);
const built = rows.map((r) => buildContract(r, ownOrg, today));
const ids = new Set();
for (const b of built) { if (ids.has(b.id)) throw new Error(`duplicate id ${b.id}`); ids.add(b.id); }

let created = 0; let existing = 0;
for (const { id, contract: c } of built) {
  const ref = db.collection('contracts').doc(id);
  const exists = (await ref.get()).exists;
  const money = c.value ? `${(c.value.amount / 100).toFixed(2)} ${c.value.currency}/${c.billingCycle}` : '—';
  console.log(`${exists ? 'EXISTS ' : 'create '} ${id.padEnd(60)} ${c.state.padEnd(11)} ${money.padEnd(22)} ${c.startDate}–${c.endDate || 'open'} next:${c.nextDeadline || '-'}`);
  if (exists) { existing++; continue; }
  if (APPLY) await ref.set(c);
  created++;
}
console.log(`\n${APPLY ? 'APPLY' : 'DRY RUN'}: ${created} ${APPLY ? 'created' : 'to create'}, ${existing} already present`);
