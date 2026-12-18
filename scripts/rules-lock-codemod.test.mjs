import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { applyLock, checkLock, EXEMPT, parseAllows, RULES_FILES } from './rules-lock-codemod.logic.mjs';

const BODY = 'return !exists(/databases/$(database)/documents/security/lock) || isOperator();';
const wrap = (body) => `service cloud.firestore {\n  function writesOpen() { ${BODY} }\n${body}\n}\n`;
const locked = (body) => applyLock(wrap(body), []);
const problems = (body, exempt = []) => checkLock(wrap(body), exempt).map((p) => p.message);

test('a write condition is parenthesized and ends with the lock', () => {
  assert.equal(locked('match /a/{id} { allow create, update: if x() || y(); }'),
    wrap('match /a/{id} { allow create, update: if (x() || y()) && writesOpen(); }'));
});

test('reads and literal false stay as they are', () => {
  const src = wrap('match /a/{id} { allow read: if x(); allow get, list: if true; allow write: if false; allow read, write: if false; }');
  assert.equal(applyLock(src, []), src);
  assert.deepEqual(checkLock(src, []), []);
});

test('literal false with a comment, parentheses or spaces is still false', () => {
  const src = wrap('allow write: if false /* server only */;\nallow delete: if ( false );');
  assert.equal(applyLock(src, []), src);
});

test('a mixed allow is split: the read keeps its condition, only the write is locked', () => {
  assert.equal(locked('    allow read, write: if x();'), wrap('    allow read: if x();\n    allow write: if (x()) && writesOpen();'));
  assert.equal(locked('match /a/{id} { allow get, delete, list: if x(); }'),
    wrap('match /a/{id} { allow get, list: if x(); allow delete: if (x()) && writesOpen(); }'));
});

test('an allow without a condition is locked too', () => {
  assert.equal(locked('allow write;'), wrap('allow write: if writesOpen();'));
  assert.equal(locked('allow read, write;'), wrap('allow read;\nallow write: if writesOpen();'));
});

test('multi-line conditions keep their comments, and no added text lands inside a comment', () => {
  assert.equal(locked("allow update: if a()   // first; not the end\n      && b('x;y')   // last\n      ;"),
    wrap("allow update: if (a()   // first; not the end\n      && b('x;y')) && writesOpen()   // last\n      ;"));
});

test('strings, map literals, path wildcards and identifiers do not confuse the scanner', () => {
  const body = "match /a/{id=**}/b/{c} {\n  // allow write: if true;\n  /* allow write: if true; */\n  function f(d) { return d.allow == 'allow write: if true;' && d.allowReuse is bool && {'a': 1}.size() == 1; }\n  allow write: if f({'a': 1, 'b': \"}\"});\n}";
  const allows = parseAllows(wrap(body));
  assert.equal(allows.length, 1);
  assert.equal(allows[0].path, '/a/{id=**}/b/{c}');
  assert.ok(locked(body).includes("allow write: if (f({'a': 1, 'b': \"}\"})) && writesOpen();"));
});

test('nested match paths are joined and siblings do not inherit', () => {
  const src = wrap('match /a/{id} { match /b/{x} { allow write: if p(); } allow write: if q(); } match /c/{id} { allow write: if r(); }');
  assert.deepEqual(parseAllows(src).map((a) => a.path), ['/a/{id}/b/{x}', '/a/{id}', '/c/{id}']);
});

test('idempotent', () => {
  const once = locked('allow read, write: if x() || y();\nallow write;\nallow delete: if z();');
  assert.equal(applyLock(once, []), once);
  assert.deepEqual(checkLock(once, []), []);
});

test('check: finds an allow without the lock, with line and path', () => {
  const [p] = checkLock(wrap('match /a/{id} {\n  allow write: if x();\n}'), []);
  assert.equal(p.line, 4);
  assert.match(p.message, /\/a\/\{id\}.*write/);
});

test('check: a lock that does not bind the whole condition does not count', () => {
  for (const c of ['a() || b() && writesOpen()', 'c ? d() : e() && writesOpen()', '(a() && writesOpen()) || b()', '!writesOpen()', 'a() // && writesOpen()\n',
    "a() && 'writesOpen()' == x", 'a() || writesOpen()', 'a() && !writesOpen()', 'a() && x.writesOpen()']) {
    assert.equal(problems(`allow write: if ${c};`).length, 1, c);
  }
});

test('check: a hand-written pure && chain with the lock last counts', () => {
  assert.deepEqual(problems("allow write: if a() && (b() || c()) && d['x ? y'] && writesOpen();"), []);
});

test('check: a locked mixed allow is still a finding (it would lock the reads)', () => {
  assert.equal(problems('allow read, write: if (x()) && writesOpen();').length, 1);
});

test('check: the lock function must be defined exactly once', () => {
  const src = 'service x { allow write: if (a()) && writesOpen(); }';
  assert.match(checkLock(src, [])[0].message, /writesOpen\(\)/);
  assert.equal(checkLock(wrap(`match /a/{id} { function writesOpen() { ${BODY} } }`), []).length, 1);
});

test('check: the body of the lock function must be exactly the agreed one, for the service of the file', () => {
  const withBody = (body, service = 'cloud.firestore') => checkLock(`service ${service} {\n  function writesOpen() {\n    ${body}\n  }\n}`, []);
  const storageBody = 'return !firestore.exists(/databases/(default)/documents/security/lock) || isOperator();';
  assert.deepEqual(withBody(BODY), []);
  assert.deepEqual(withBody(BODY.replace(' || ', '\n      || ') + ' // comment'), []);
  assert.deepEqual(withBody(storageBody, 'firebase.storage'), []);
  for (const b of ['return true;', BODY.replace('!', ''), BODY.replace('isOperator()', 'isAdmin()'), BODY.replace('lock)', 'lock2)'), `let x = 1; ${BODY}`,
    BODY.replace(';', ' || signedIn();'), storageBody]) {
    assert.match(withBody(b)[0]?.message ?? '', /body/, b);
  }
  assert.match(withBody(BODY, 'firebase.storage')[0]?.message ?? '', /body/);
});

test('exemptions: one that matches two allows is a finding', () => {
  const exempt = [{ path: '/a/{id}', methods: 'create', reason: 'r' }];
  assert.match(checkLock(wrap('match /a/{id} { allow create: if x(); allow create: if y(); }'), exempt)[0]?.message ?? '', /2 allows/);
  assert.match(checkLock(wrap('match /a/{id} { allow create: if x(); allow create: if (y()) && writesOpen(); }'), exempt)[0]?.message ?? '', /2 allows/);
});

test('the folder album exemption covers new files only', () => {
  assert.match(EXEMPT['storage-private.rules'].find((e) => e.methods === 'create').only, /resource == null/);
});

test('exemptions: skipped by path and methods, and a stale one is a finding', () => {
  const exempt = [{ path: '/a/{id}', methods: 'create', reason: 'r' }];
  const src = wrap('match /a/{id} { allow create: if x(); allow delete: if (x()) && writesOpen(); }');
  assert.equal(applyLock(src, exempt), src);
  assert.deepEqual(checkLock(src, exempt), []);
  assert.match(checkLock(wrap('match /b/{id} { allow read: if x(); }'), exempt)[0].message, /exemption/);
  assert.match(checkLock(locked('match /a/{id} { allow create: if x(); }'), exempt)[0].message, /exemption/);
});

test('exemptions: `only` restricts it to the allow whose condition contains the text', () => {
  const exempt = [{ path: '/a/{id}', methods: 'create', only: "t == 'folder'", reason: 'r' }];
  const out = applyLock(wrap("match /a/{id} { allow create: if t == 'folder'; allow create: if t == 'section'; }"), exempt);
  assert.ok(out.includes("allow create: if t == 'folder'; allow create: if (t == 'section') && writesOpen();"));
  assert.deepEqual(checkLock(out, exempt), []);
});

test('unterminated text throws instead of guessing', () => {
  assert.throws(() => applyLock('allow write: if x()', []), /line 1/);
  assert.throws(() => applyLock("allow write: if x('a;", []), /line 1/);
});

test('the rules files of the repo are locked and the codemod leaves them alone', () => {
  for (const file of RULES_FILES) {
    const src = readFileSync(fileURLToPath(new URL(`../${file}`, import.meta.url)), 'utf8');
    assert.deepEqual(checkLock(src, EXEMPT[file] ?? []), [], file);
    assert.equal(applyLock(src, EXEMPT[file] ?? []), src, file);
  }
});
