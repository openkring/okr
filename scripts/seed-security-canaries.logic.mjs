// Pure parts of scripts/seed-security-canaries.mjs (spec 1.228 §4.9, rule W9): what the decoys look like.
//
// - `tenants: ['system']` AND `isArchived: true`: every app list reads `tenants in [<tenant>, 'system']` with
//   `isArchived == false` (getSystemQuery), so a decoy that is not archived would show up in every app.
// - Any write to a decoy raises W9, also one of our own functions. So the records already hold what a function would add
//   later: `createdAt` (onBillCreated), `accountTenants` (backfillAccountTenants).
// - The repository is public. So no name, text or path of a decoy is in the code: they come from the git-ignored
//   apps/functions/.env.security, and what is missing there is made up at random.
import { randomInt } from 'node:crypto';

import { randomWord } from './security-audit-setup.logic.mjs';

export const PERSONS = 'persons';
export const BILLS = 'bills';
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
/** 20 letters and digits, the form of an id Firestore makes. */
export const randomId = () => Array.from({ length: 20 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');

export function parseArgs(argv) {
  const unknown = argv.filter((a) => a !== '--dry-run');
  if (unknown.length) return { error: `Unknown option: ${unknown.join(' ')}. Usage: node scripts/seed-security-canaries.mjs [--dry-run]` };
  return { dryRun: argv.includes('--dry-run') };
}

const name = (syllables) => { const w = randomWord(syllables); return w[0].toUpperCase() + w.slice(1); };
const MADE_UP = {
  SECURITY_DECOY_FIRST_NAME: () => name(2),
  SECURITY_DECOY_LAST_NAME: () => name(3),
  SECURITY_DECOY_BILL_TITLE: () => `${name(3)} ${randomInt(1000, 99999)}`,
  SECURITY_DECOY_NOTE: () => `${randomInt(100, 9999)}/${randomInt(2012, 2025)}`,
  // a folder of its own, of no tenant: no app can read it, and no job of ours cleans it up
  SECURITY_DECOY_OBJECT: () => `tenant/${randomWord()}/${randomWord()}/${randomId()}.pdf`,
};
export const DECOY_KEYS = Object.keys(MADE_UP);

/** Why a path cannot be the one of the decoy object, '' when it can. `tenants` = the ids of the existing tenants. */
export function decoyPathProblem(path, tenants = []) {
  if (!path.startsWith('tenant/')) return 'it must start with tenant/ (no bucket name, no slash in front)';
  if (!path.endsWith('.pdf')) return 'it must end with .pdf';
  if (/[^\w ./-]/.test(path)) return 'only the letters a to z, digits, space, dot, hyphen and underscore are possible, so no umlauts or accents';
  const parts = path.split('/').slice(1);
  if (parts.length < 2) return 'it needs a folder of its own between tenant/ and the file name';
  if (parts.some((p) => !/^\w/.test(p))) return 'every folder and the file name must start with a letter, a digit or an underscore';
  // in there members and our own jobs (runBillScanReap) could touch the file, and that locks the project
  if (tenants.includes(parts[0].toLowerCase())) return `«${parts[0]}» is an existing tenant: its members or our own jobs could touch the file and so lock the project. Take a folder name no tenant has`;
  return '';
}

/** The texts of the decoys from the file (null = no file), and the lines to add to it for those that were missing. */
export function decoyValues(text, tenants = []) {
  const values = {};
  let added = '';
  for (const key of DECOY_KEYS) {
    const line = new RegExp(`^${key}=(.*)$`, 'm').exec(text ?? '');
    values[key] = (line?.[1] ?? '').trim().replace(/^(["'])(.*)\1$/, '$2');
    if (!values[key]) added += `${key}=${values[key] = MADE_UP[key]()}\n`;
  }
  const problem = decoyPathProblem(values.SECURITY_DECOY_OBJECT, tenants);
  if (problem) throw new Error(`SECURITY_DECOY_OBJECT cannot be ${values.SECURITY_DECOY_OBJECT}: ${problem}. Example: tenant/<folder of no tenant>/<file>.pdf`);
  return { values, added };
}

/** A one-page PDF with correct offsets: a file whose content does not fit its type would raise W3. */
export function pdf(text) {
  const stream = `BT /F1 12 Tf 72 770 Td (${text.replace(/[^\x20-\x7e]|[()\\]/g, '')}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets = objects.map((o, i) => { const at = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return at; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/** The decoys; `now` is a StoreDateTime (yyyyMMddHHmmss), `v` the values of decoyValues(). */
export function buildDecoys(now, v) {
  const base = { tenants: ['system'], isArchived: true, index: '', tags: '', notes: v.SECURITY_DECOY_NOTE };
  const person = {
    ...base, firstName: v.SECURITY_DECOY_FIRST_NAME, lastName: v.SECURITY_DECOY_LAST_NAME, gender: '', isDeceased: false, deathYear: '',
    accountTenants: [], isSystem: true, favZipCode: '', bexioId: '',
  };
  const bill = {
    ...base, title: v.SECURITY_DECOY_BILL_TITLE, billId: '', billDate: now.slice(0, 8), dueDate: now.slice(0, 8), state: 'paid',
    totalAmount: { amount: 0, currency: 'CHF', periodicity: 'one-time' }, paymentDate: now.slice(0, 8), bexioUrl: '', attachments: [], payments: [], bookingAccount: '', lines: [],
    paymentReference: '', creditorIban: '', paymentAccountKey: '', bookingKeys: [], trainerInvoiceKey: '', accountingTenantId: '', createdAt: now, anonymizedAt: '',
  };
  return {
    docs: [{ collection: PERSONS, id: randomId(), data: person }, { collection: BILLS, id: randomId(), data: bill }],
    object: { name: v.SECURITY_DECOY_OBJECT, contentType: 'application/pdf', body: pdf(`${v.SECURITY_DECOY_BILL_TITLE}, ${v.SECURITY_DECOY_NOTE}`) },
  };
}

/** The id of the decoy among the system documents of a collection ([{ id, data }]), recognised by the texts of the file. */
export const findExisting = (collection, docs, v) =>
  docs.find(({ data }) => data.notes === v.SECURITY_DECOY_NOTE && data.isArchived === true && JSON.stringify(data.tenants) === '["system"]'
    && (collection === PERSONS ? data.firstName === v.SECURITY_DECOY_FIRST_NAME && data.lastName === v.SECURITY_DECOY_LAST_NAME : data.title === v.SECURITY_DECOY_BILL_TITLE))?.id;

/** The value of the secret SECURITY_CANARIES, as apps/functions/src/security/canaries.ts reads it. */
export const secretJson = ({ docs, objects }) => JSON.stringify({ docs, objects });
