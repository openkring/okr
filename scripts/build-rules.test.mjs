// Run: node --test scripts/build-rules.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { RULES_OUTPUT, RULES_SOURCE, stripRules } from './build-rules.logic.mjs';
import { checkLock, countAllows } from './rules-lock-codemod.logic.mjs';

const read = (file) => readFileSync(fileURLToPath(new URL(`../${file}`, import.meta.url)), 'utf8');

test('comments and indentation go, the lines stay', () => {
  assert.equal(stripRules('a {\n  // note\n    b; // trailing\n\n}\n'), 'a {\n\nb;\n\n}\n');
});

test('a block comment keeps its line breaks and separates tokens', () => {
  assert.equal(stripRules('a/* x\n y */b/**/c'), 'a\nb c');
});

test('comment marks inside strings are text', () => {
  const src = `x.matches('https://.*') && y == "/* no */" && z == 'it\\'s // here';`;
  assert.equal(stripRules(src), src);
});

test('an apostrophe or a quote inside a comment opens no string', () => {
  assert.equal(stripRules("// the caller's \"own\nx;"), '\nx;');
});

test('an unclosed string or comment is an error with its line', () => {
  assert.throws(() => stripRules("a\nb == 'x\n"), /line 2: string/);
  assert.throws(() => stripRules('a\n/* x'), /line 2: comment/);
});

test('firestore.rules: same lines, same allows, still locked, stripping twice changes nothing', () => {
  const src = read(RULES_SOURCE);
  const out = stripRules(src);
  assert.equal(out.split('\n').length, src.split('\n').length);
  assert.deepEqual(countAllows(out, []), countAllows(src, []));
  assert.deepEqual(checkLock(out, []), []);
  assert.equal(stripRules(out), out);
});

test('every firebase config uses the stripped file, and the deploy builds it first', () => {
  const { firestore } = JSON.parse(read('firebase.json'));
  assert.equal(firestore.rules, RULES_OUTPUT);
  assert.match(firestore.predeploy, /build-rules\.mjs/);
  assert.equal(JSON.parse(read('firebase.storage-test.json')).firestore.rules, RULES_OUTPUT);
});
