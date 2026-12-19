import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { magicMismatch, ransomName } from '../libs/security/event/util/src/lib/ransomware-rules.ts';
import { BILLS, PERSONS, buildDecoys, findExisting, parseArgs, randomId, secretJson } from './seed-security-canaries.logic.mjs';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'seed-security-canaries.mjs');
const NOW = '20261219101112';

test('ids look like the ids Firestore makes and never repeat', () => {
  const ids = Array.from({ length: 200 }, () => randomId());
  assert.equal(new Set(ids).size, 200);
  for (const id of ids) assert.match(id, /^[A-Za-z0-9]{20}$/);
  for (const id of ids) assert.doesNotMatch(id, /canary|decoy/i);
});

test('the decoys stay out of every app list: archived, and of no real tenant', () => {
  const d = buildDecoys(NOW);
  assert.deepEqual(d.docs.map((x) => x.collection), [PERSONS, BILLS]);
  for (const { data } of d.docs) {
    assert.deepEqual(data.tenants, ['system']);
    assert.equal(data.isArchived, true); // getSystemQuery reads ['<tenant>', 'system'] with isArchived == false
    assert.equal('okey' in data, false);
  }
});

test('no function of ours writes to a decoy after it was made', () => {
  const [person, bill] = buildDecoys(NOW).docs.map((x) => x.data);
  assert.deepEqual(person.accountTenants, []); // backfillAccountTenants writes a person without this list
  assert.equal(bill.createdAt, NOW);           // onBillCreated stamps a bill without it
  assert.equal(bill.accountingTenantId, '');   // in no books
  assert.equal(bill.trainerInvoiceKey, '');
});

test('nobody takes the decoy person for a member', () => {
  const [person] = buildDecoys(NOW).docs.map((x) => x.data);
  assert.equal(person.isSystem, true); // «eine technische Person, kein Mensch»
  assert.match(person.notes, /nicht ändern oder löschen/);
  assert.equal(person.favZipCode, '');
});

test('the decoy object is a real PDF outside every path a job cleans up', () => {
  const { object } = buildDecoys(NOW);
  assert.match(object.name, /^tenant\/system\/archive\/[A-Za-z0-9]{20}\.pdf$/);
  assert.equal(object.contentType, 'application/pdf');
  assert.equal(magicMismatch(new Uint8Array(object.body.subarray(0, 16)), 'application/pdf'), false);
  assert.equal(ransomName(object.name), false);
  const pdf = object.body.toString('latin1');
  assert.match(pdf, /%%EOF\s*$/);
  const xref = Number(/startxref\s+(\d+)/.exec(pdf)[1]);
  assert.equal(pdf.slice(xref, xref + 4), 'xref');
});

test('the secret JSON is what canaries.ts reads', () => {
  const d = buildDecoys(NOW);
  const json = JSON.parse(secretJson({ docs: d.docs.map((x) => x.id), objects: [d.object.name] }));
  assert.deepEqual(Object.keys(json), ['docs', 'objects']);
  assert.equal(json.docs.length, 2);
  assert.deepEqual(json.objects, [d.object.name]);
});

test('existing decoys are found by their marker only', () => {
  const [p] = buildDecoys(NOW).docs;
  const other = { id: 'real', data: { tenants: ['system'], isArchived: false, notes: 'Regatta' } };
  assert.deepEqual(findExisting([{ id: p.id, data: p.data }, other, { id: 'x', data: { ...p.data, tenants: ['scs'] } }]), [p.id]);
});

test('the arguments: --dry-run, --again, nothing else', () => {
  assert.deepEqual(parseArgs([]), { dryRun: false, again: false });
  assert.deepEqual(parseArgs(['--dry-run', '--again']), { dryRun: true, again: true });
  assert.match(parseArgs(['--yes']).error, /--yes/);
});

test('--dry-run needs no network or credentials and prints the JSON, the command and the warning', () => {
  const r = spawnSync(process.execPath, [SCRIPT, '--dry-run'], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: '/nonexistent', GOOGLE_APPLICATION_CREDENTIALS: '/nonexistent/x.json' } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /nothing was written/i);
  assert.match(r.stdout, /\{"docs":\["[A-Za-z0-9]{20}","[A-Za-z0-9]{20}"\],"objects":\["tenant\/system\//);
  assert.match(r.stdout, /firebase functions:secrets:set SECURITY_CANARIES/);
  assert.match(r.stdout, /W9/);
});

test('without a yes nothing is written', () => {
  const r = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8', input: 'n\n', env: { PATH: '/usr/bin:/bin', HOME: '/nonexistent', GOOGLE_APPLICATION_CREDENTIALS: '/nonexistent/x.json' } });
  assert.notEqual(r.status, 0);
  assert.match(r.stdout + r.stderr, /Nothing was written/);
});
