// Pure parts of scripts/seed-security-canaries.mjs (spec 1.228 §4.9, rule W9): what the decoys look like.
//
// - `tenants: ['system']` AND `isArchived: true`: every app list reads `tenants in [<tenant>, 'system']` with
//   `isArchived == false` (getSystemQuery), so a decoy that is not archived would show up in every app.
// - Any write to a decoy raises W9, also one of our own functions. So the records already hold what a function would add
//   later: `createdAt` (onBillCreated), `accountTenants` (backfillAccountTenants).
// - The ids look like any other id. The names say «internal record» to a human who meets one, and nothing about an alarm.
import { randomInt } from 'node:crypto';

export const PERSONS = 'persons';
export const BILLS = 'bills';
export const OBJECT_PREFIX = 'tenant/system/archive/';
/** Also the marker a later run finds the decoys by. */
export const NOTES = 'Interner Systemeintrag. Bitte nicht ändern oder löschen.';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
/** 20 letters and digits, the form of an id Firestore makes. */
export const randomId = () => Array.from({ length: 20 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');

export function parseArgs(argv) {
  const unknown = argv.filter((a) => a !== '--dry-run' && a !== '--again');
  if (unknown.length) return { error: `Unknown option: ${unknown.join(' ')}. Usage: node scripts/seed-security-canaries.mjs [--dry-run] [--again]` };
  return { dryRun: argv.includes('--dry-run'), again: argv.includes('--again') };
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

/** The decoys of one run; `now` is a StoreDateTime (yyyyMMddHHmmss). */
export function buildDecoys(now) {
  const base = { tenants: ['system'], isArchived: true, index: '', tags: '', notes: NOTES };
  const person = {
    ...base, firstName: 'Archiv', lastName: 'Systemeintrag', gender: '', isDeceased: false, deathYear: '',
    accountTenants: [], isSystem: true, favZipCode: '', bexioId: '',
  };
  const bill = {
    ...base, title: 'Archivbeleg Systemeintrag', billId: '', billDate: now.slice(0, 8), dueDate: now.slice(0, 8), state: 'paid',
    totalAmount: { amount: 0, currency: 'CHF', periodicity: 'one-time' }, paymentDate: now.slice(0, 8), bexioUrl: '', attachments: [], payments: [], bookingAccount: '', lines: [],
    paymentReference: '', creditorIban: '', paymentAccountKey: '', bookingKeys: [], trainerInvoiceKey: '', accountingTenantId: '', createdAt: now, anonymizedAt: '',
  };
  return {
    docs: [{ collection: PERSONS, id: randomId(), data: person }, { collection: BILLS, id: randomId(), data: bill }],
    object: { name: `${OBJECT_PREFIX}${randomId()}.pdf`, contentType: 'application/pdf', body: pdf('Archivbeleg. Interner Systemeintrag.') },
  };
}

/** The decoys among the system documents of a collection: [{ id, data }] -> ids. */
export const findExisting = (docs) =>
  docs.filter(({ data }) => data.notes === NOTES && data.isArchived === true && JSON.stringify(data.tenants) === '["system"]').map((d) => d.id);

/** The value of the secret SECURITY_CANARIES, as apps/functions/src/security/canaries.ts reads it. */
export const secretJson = ({ docs, objects }) => JSON.stringify({ docs, objects });
