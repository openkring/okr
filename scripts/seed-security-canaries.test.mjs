import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { magicMismatch, ransomName } from '../libs/security/event/util/src/lib/ransomware-rules.ts';
import { BILLS, DECOY_KEYS, PERSONS, buildDecoys, decoyPathProblem, decoyValues, findExisting, parseArgs, randomId, secretJson } from './seed-security-canaries.logic.mjs';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'seed-security-canaries.mjs');
const NOW = '20261219101112';
const FILE = ['SECURITY_CANARY_BUCKET=b-c', 'SECURITY_DECOY_FIRST_NAME=Anna Lea', 'SECURITY_DECOY_LAST_NAME="Muster"', 'SECURITY_DECOY_BILL_TITLE=Bootsplatz 2019',
  'SECURITY_DECOY_NOTE=siehe Ordner 12', 'SECURITY_DECOY_OBJECT=tenant/abc/ablage/scan-12.pdf', ''].join('\n');
const V = decoyValues(FILE).values;

test('names, note and path come from the file', () => {
  assert.deepEqual(V, { SECURITY_DECOY_FIRST_NAME: 'Anna Lea', SECURITY_DECOY_LAST_NAME: 'Muster', SECURITY_DECOY_BILL_TITLE: 'Bootsplatz 2019', SECURITY_DECOY_NOTE: 'siehe Ordner 12', SECURITY_DECOY_OBJECT: 'tenant/abc/ablage/scan-12.pdf' });
  assert.equal(decoyValues(FILE).added, '');
  const d = buildDecoys(NOW, V);
  const [person, bill] = d.docs.map((x) => x.data);
  assert.deepEqual([person.firstName, person.lastName, person.notes], ['Anna Lea', 'Muster', 'siehe Ordner 12']);
  assert.deepEqual([bill.title, bill.notes], ['Bootsplatz 2019', 'siehe Ordner 12']);
  assert.equal(d.object.name, 'tenant/abc/ablage/scan-12.pdf');
});

test('missing values are made up at random, and only those are added to the file', () => {
  const runs = Array.from({ length: 50 }, () => decoyValues(null));
  for (const k of DECOY_KEYS) assert.ok(new Set(runs.map((r) => r.values[k])).size > 40, k);
  for (const r of runs) {
    assert.deepEqual(decoyValues(r.added).values, r.values, 'what is written reads back the same');
    assert.match(r.values.SECURITY_DECOY_OBJECT, /^tenant\/[a-z]+\/[a-z]+\/[A-Za-z0-9]{20}\.pdf$/);
    assert.equal(ransomName(r.values.SECURITY_DECOY_OBJECT), false);
  }
  const part = decoyValues('SECURITY_DECOY_NOTE=x1\n');
  assert.equal(part.values.SECURITY_DECOY_NOTE, 'x1');
  assert.doesNotMatch(part.added, /NOTE/);
});

test('a path that cannot be one is refused', () => {
  for (const p of ['/tenant/a.pdf', 'gs://b/tenant/a.pdf', 'tenant/a.docx', 'tenant/../a.pdf', 'a.pdf']) assert.throws(() => decoyValues(`SECURITY_DECOY_OBJECT=${p}`), /SECURITY_DECOY_OBJECT/, p);
});

test('a path in the folder of a tenant is refused: its members and our own jobs could touch it', () => {
  for (const p of ['tenant/scs/ocr/bill/x.pdf', 'tenant/SCS/x.pdf']) assert.match(decoyPathProblem(p, ['scs', 'bka']), /existing tenant/, p);
  assert.equal(decoyPathProblem('tenant/scsalt/ocr/x.pdf', ['scs', 'bka']), '');
  assert.throws(() => decoyValues('SECURITY_DECOY_OBJECT=tenant/scs/x.pdf', ['scs']), /existing tenant/);
});

test('a refused path says why', () => {
  const why = { 'gs://b/tenant/a/b.pdf': /start with tenant/, 'tenant/a/b.docx': /end with \.pdf/, 'tenant/ablage/bühne.pdf': /umlauts/, 'tenant/a.pdf': /folder of its own/, 'tenant/a/../b.pdf': /must start with a letter/ };
  for (const [path, text] of Object.entries(why)) assert.match(decoyPathProblem(path), text, path);
});

// The repository is public: whoever reads it must not be able to pick out the decoys by a fixed text.
test('no text of a decoy is fixed in the code', () => {
  const strings = (v) => (typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : []);
  const code = ['seed-security-canaries.mjs', 'seed-security-canaries.logic.mjs', 'security-audit-setup.logic.mjs'].map((f) => readFileSync(join(dirname(SCRIPT), f), 'utf8')).join('\n');
  const d = buildDecoys(NOW, decoyValues(null).values);
  const ordinary = new Set(['system', 'paid', 'CHF', 'one-time', NOW, NOW.slice(0, 8), '']); // values of any record
  for (const s of [...d.docs.flatMap((x) => strings(x.data)), d.object.name]) if (!ordinary.has(s)) assert.equal(code.includes(s), false, s);
  assert.doesNotMatch(d.object.body.toString('latin1'), /system|intern|decoy|canary|archiv/i);
});

test('ids look like the ids Firestore makes and never repeat', () => {
  const ids = Array.from({ length: 200 }, () => randomId());
  assert.equal(new Set(ids).size, 200);
  for (const id of ids) assert.match(id, /^[A-Za-z0-9]{20}$/);
  for (const id of ids) assert.doesNotMatch(id, /canary|decoy/i);
});

test('the decoys stay out of every app list: archived, and of no real tenant', () => {
  const d = buildDecoys(NOW, V);
  assert.deepEqual(d.docs.map((x) => x.collection), [PERSONS, BILLS]);
  for (const { data } of d.docs) {
    assert.deepEqual(data.tenants, ['system']);
    assert.equal(data.isArchived, true); // getSystemQuery reads ['<tenant>', 'system'] with isArchived == false
    assert.equal('okey' in data, false);
  }
});

test('no function of ours writes to a decoy after it was made', () => {
  const [person, bill] = buildDecoys(NOW, V).docs.map((x) => x.data);
  assert.deepEqual(person.accountTenants, []); // backfillAccountTenants writes a person without this list
  assert.equal(bill.createdAt, NOW);           // onBillCreated stamps a bill without it
  assert.equal(bill.accountingTenantId, '');   // in no books
  assert.equal(bill.trainerInvoiceKey, '');
});

test('nobody takes the decoy person for a member', () => {
  const [person] = buildDecoys(NOW, V).docs.map((x) => x.data);
  assert.equal(person.isSystem, true); // «eine technische Person, kein Mensch»
  assert.equal(person.favZipCode, '');
});

test('the decoy object is a real PDF', () => {
  const { object } = buildDecoys(NOW, V);
  assert.equal(object.contentType, 'application/pdf');
  assert.equal(magicMismatch(new Uint8Array(object.body.subarray(0, 16)), 'application/pdf'), false);
  assert.equal(ransomName(object.name), false);
  const pdf = object.body.toString('latin1');
  assert.match(pdf, /%%EOF\s*$/);
  const xref = Number(/startxref\s+(\d+)/.exec(pdf)[1]);
  assert.equal(pdf.slice(xref, xref + 4), 'xref');
});

test('the secret JSON is what canaries.ts reads', () => {
  const d = buildDecoys(NOW, V);
  const json = JSON.parse(secretJson({ docs: d.docs.map((x) => x.id), objects: [d.object.name] }));
  assert.deepEqual(Object.keys(json), ['docs', 'objects']);
  assert.equal(json.docs.length, 2);
  assert.deepEqual(json.objects, [d.object.name]);
});

test('existing decoys are found by the texts of the file only', () => {
  const [p, b] = buildDecoys(NOW, V).docs;
  const list = [{ id: 'real', data: { ...p.data, notes: 'Regatta' } }, { id: 'live', data: { ...p.data, isArchived: false } }, { id: 'scs', data: { ...p.data, tenants: ['scs'] } }, { id: 'other', data: { ...p.data, lastName: 'Echt' } }];
  assert.equal(findExisting(PERSONS, [...list, { id: p.id, data: p.data }], V), p.id);
  assert.equal(findExisting(BILLS, [{ id: 'x', data: { ...b.data, title: 'Miete' } }, { id: b.id, data: b.data }], V), b.id);
  assert.equal(findExisting(PERSONS, list, V), undefined);
});

test('the arguments: --dry-run, nothing else', () => {
  assert.deepEqual(parseArgs([]), { dryRun: false });
  assert.deepEqual(parseArgs(['--dry-run']), { dryRun: true });
  assert.match(parseArgs(['--yes']).error, /--yes/);
});

function runSeed(args, { input = '', env = FILE } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'seed-'));
  try {
    const file = join(dir, 'env.security');
    if (env !== null) writeFileSync(file, env);
    const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', input, env: { PATH: '/usr/bin:/bin', HOME: '/nonexistent', GOOGLE_APPLICATION_CREDENTIALS: '/nonexistent/x.json', SECURITY_ENV_FILE: file } });
    return { code: r.status, text: r.stdout + r.stderr, file, after: existsSync(file) ? readFileSync(file, 'utf8') : null };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('--dry-run needs no network or credentials, writes no file, and says which file it uses', () => {
  const r = runSeed(['--dry-run']);
  assert.equal(r.code, 0, r.text);
  assert.ok(r.text.includes(r.file));
  assert.match(r.text, /nothing was written/i);
  assert.match(r.text, /\{"docs":\["[A-Za-z0-9]{20}","[A-Za-z0-9]{20}"\],"objects":\["tenant\/abc\/ablage\/scan-12\.pdf"\]\}/);
  assert.match(r.text, /firebase functions:secrets:set SECURITY_CANARIES/);
  assert.match(r.text, /W9/);
  const none = runSeed(['--dry-run'], { env: null });
  assert.equal(none.code, 0, none.text);
  assert.equal(none.after, null);
  assert.match(none.text, /does not exist/);
});

test('the script refuses the folder of a tenant with a readable line, not a stack trace', () => {
  const r = runSeed(['--dry-run'], { env: FILE.replace('tenant/abc/', 'tenant/scs/') });
  assert.equal(r.code, 2, r.text);
  assert.match(r.text, /«scs» is an existing tenant/);
  assert.doesNotMatch(r.text, /at decoyValues/);
});

test('without a yes nothing is written, the file neither', () => {
  for (const env of [FILE, null, 'SECURITY_CANARY_BUCKET=b-c\n']) {
    const r = runSeed([], { input: 'n\n', env });
    assert.notEqual(r.code, 0);
    assert.match(r.text, /Nothing was written/);
    assert.equal(r.after, env);
  }
});
