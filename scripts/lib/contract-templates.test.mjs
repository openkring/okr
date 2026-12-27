// Run: node --test scripts/lib/contract-templates.test.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { checkContractTemplate, parseApply, seedContractTemplates, templateDocs } from './contract-templates.mjs';

const field = (key, over = {}) => ({ id: key, key, label: key, type: 'number', required: true, width: 'half', order: 0, ...over });
const HTML = '<p>{{betrag}}</p>{{#each signatures}}{{name}} {{pattern}}{{/each}}';
const good = (over = {}) => ({ id: 'x-test', name: 'Test', description: '', contractType: 'loan', html: HTML, css: 'p{}', fields: [field('betrag')], ...over });

test('accepts a template whose text and fields match', () => {
  assert.deepEqual(checkContractTemplate(good()), []);
});

test('names what is wrong', () => {
  const wrong = (over, pattern) => assert.match(checkContractTemplate(good(over)).join('\n'), pattern);
  wrong({ html: HTML + '{{unbekannt}}' }, /unknown unbekannt/);
  wrong({ html: '<p>{{betrag}}</p>' }, /noSignatures/);
  wrong({ html: '{{#if betrag}}' + HTML }, /compile/);
  wrong({ fields: [field('betrag'), field('extra', { order: 1 })] }, /unused extra/);
  wrong({ fields: [field('betrag'), field('betrag', { order: 1 })] }, /used twice/);
  wrong({ fields: [field('betrag', { label: '' })] }, /label/);
  wrong({ fields: [field('betrag', { order: 4 })] }, /order is 4/);
  wrong({ fields: [field('betrag', { visibleIf: { match: 'all', conditions: [{ fieldId: 'later', op: 'isChecked' }] } })] }, /no earlier field/);
  wrong({ fields: [field('betrag', { min: 5, max: 1 })] }, /betrag/);
  wrong({ fields: [] }, /no form fields/);
  wrong({ contractType: 'darlehen' }, /unknown contract type/);
  wrong({ id: 'A/b' }, /not valid/);
});

test('refuses a field with the name of a standard value', () => {
  assert.notDeepEqual(checkContractTemplate(good({ html: HTML.replace('betrag', 'sender'), fields: [field('sender')] })), []);
});

test('builds an unpublished template that Firestore can store', () => {
  const { template, version } = templateDocs('bkg', good(), '20270101');
  assert.deepEqual([template.tenants, template.category, template.contractType, template.kind], [['bkg'], 'contract', 'loan', 'pdf']);
  assert.deepEqual([template.currentVersion, template.draftVersion, template.status], [0, 1, 'draft']);
  assert.deepEqual([version.version, version.status, version.html, version.fields.length], [1, 'draft', HTML, 1]);
  assert.match(template.index, /Test/);
  for (const doc of [template, version]) {
    assert.ok(!('okey' in doc));
    assert.ok(Object.values(doc).every((value) => value !== undefined));
  }
});

// ── seeding against a small fake store ──

const dir = mkdtempSync(join(tmpdir(), 'contract-templates-'));
after(() => rmSync(dir, { recursive: true, force: true }));
writeFileSync(join(dir, 'contract.css'), 'p{}');
writeFileSync(join(dir, 'x-test.hbs'), HTML);
writeFileSync(join(dir, 'x-test.fields.json'), JSON.stringify([field('betrag')]));
writeFileSync(join(dir, 'x-bad.hbs'), '{{nope}}');
writeFileSync(join(dir, 'x-bad.fields.json'), JSON.stringify([field('betrag')]));

function fakeDb(existing = []) {
  const docs = new Map(existing.map((path) => [path, 'old']));
  const collection = (base) => (name) => ({ doc: (id) => ({ path: `${base}${name}/${id}`, collection: collection(`${base}${name}/${id}/`) }) });
  const tx = { get: async (ref) => ({ exists: docs.has(ref.path) }), create: (ref, data) => docs.set(ref.path, data) };
  return { docs, collection: collection(''), runTransaction: (fn) => fn(tx) };
}
const entry = (id) => ({ id, name: 'Test', description: '', contractType: 'loan' });
async function seed(db, ids, apply) {
  const lines = [];
  const ok = await seedContractTemplates({ tenantId: 'bkg', dir, templates: ids.map(entry), apply, db, log: (line) => lines.push(line) });
  return { ok, text: lines.join('\n') };
}

test('writes nothing in a dry run', async () => {
  const db = fakeDb();
  const { ok, text } = await seed(db, ['x-test'], false);
  assert.ok(ok);
  assert.equal(db.docs.size, 0);
  assert.match(text, /would create template x-test, 1 draft version, 1 fields, 0 findings/);
});

test('creates the template and its first draft', async () => {
  const db = fakeDb();
  await seed(db, ['x-test'], true);
  assert.deepEqual([...db.docs.keys()], ['templates/x-test', 'templates/x-test/versions/1']);
});

test('leaves an existing template alone', async () => {
  const db = fakeDb(['templates/x-test']);
  const { text } = await seed(db, ['x-test'], true);
  assert.deepEqual([...db.docs], [['templates/x-test', 'old']]);
  assert.match(text, /SKIP/);
});

test('writes none of them when one has a finding', async () => {
  const db = fakeDb();
  const { ok, text } = await seed(db, ['x-test', 'x-bad'], true);
  assert.equal(ok, false);
  assert.equal(db.docs.size, 0);
  assert.match(text, /FINDING.*x-bad.*nope/);
});

test('takes only --apply', () => {
  assert.equal(parseApply([]), false);
  assert.equal(parseApply(['--apply']), true);
  assert.throws(() => parseApply(['--aply']), /unknown argument/);
});
