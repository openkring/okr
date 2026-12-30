// Run: node --test scripts/release-push.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pushRelease } from './release-push.mjs';

const ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };
Object.assign(process.env, ENV); // pushRelease inherits it

// A bare origin, a release checkout with an unpushed tagged release commit, and another session's clone.
function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'release-push-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (dir, ...args) => execFileSync('git', args, { cwd: join(root, dir), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('.', 'init', '-q', '--bare', '-b', 'main', 'origin.git');
  git('.', 'clone', '-q', 'origin.git', 'release');
  git('release', 'checkout', '-q', '-B', 'main');
  const commitFile = (dir, name, text) => { writeFileSync(join(root, dir, name), text); git(dir, 'add', name); git(dir, 'commit', '-qm', name); };
  const bumpPointer = (dir, path, digit) => { git(dir, 'update-index', '--add', '--cacheinfo', `160000,${digit.repeat(40)},${path}`); git(dir, 'commit', '-qm', `bump ${path}`); };
  commitFile('release', 'package.json', '1');
  bumpPointer('release', 'planning', '1');
  git('release', 'push', '-q', 'origin', 'HEAD:main');
  git('.', 'clone', '-q', 'origin.git', 'other');
  commitFile('release', 'package.json', '2');
  git('release', 'tag', '-a', 'v2', '-m', 'v2');
  const released = git('release', 'rev-parse', 'HEAD');
  return { cwd: join(root, 'release'), git, commitFile, bumpPointer, released, pushOther: () => git('other', 'push', '-q', 'origin', 'HEAD:main') };
}

test('origin did not move: plain push, no merge', (t) => {
  const s = setup(t);
  pushRelease({ cwd: s.cwd, tag: 'v2' });
  assert.equal(s.git('origin.git', 'rev-parse', 'main'), s.released);
  assert.equal(s.git('origin.git', 'rev-parse', 'v2^{commit}'), s.released);
});

test('origin moved by planning only: merged and pushed, the tag stays on the release commit', (t) => {
  const s = setup(t);
  s.bumpPointer('other', 'planning', '2'); s.pushOther();
  pushRelease({ cwd: s.cwd, tag: 'v2' });
  assert.equal(s.git('origin.git', 'rev-parse', 'main'), s.git('release', 'rev-parse', 'HEAD'));
  assert.equal(s.git('origin.git', 'rev-parse', 'v2^{commit}'), s.released);
  assert.match(s.git('origin.git', 'ls-tree', 'main', 'planning'), /2{40}/);
  assert.equal(s.git('origin.git', 'show', 'main:package.json'), '2');
});

test('origin moves between the fetch and the push: retried', (t) => {
  const s = setup(t);
  pushRelease({ cwd: s.cwd, tag: 'v2', beforePush: (n) => { if (n === 1) { s.bumpPointer('other', 'planning', '3'); s.pushOther(); } } });
  assert.match(s.git('origin.git', 'ls-tree', 'main', 'planning'), /3{40}/);
  assert.equal(s.git('origin.git', 'rev-parse', 'v2^{commit}'), s.released);
});

for (const [what, change] of [
  ['code', (s) => s.commitFile('other', 'code.ts', 'x')],
  ['an app pointer', (s) => s.bumpPointer('other', 'apps/scs-app', '4')],
]) {
  test(`origin moved by planning and ${what}: refused, nothing merged or pushed`, (t) => {
    const s = setup(t);
    s.bumpPointer('other', 'planning', '2'); change(s); s.pushOther();
    const before = s.git('origin.git', 'rev-parse', 'main');
    assert.throws(() => pushRelease({ cwd: s.cwd, tag: 'v2' }), /more than planning: (code\.ts|apps\/scs-app)/);
    assert.equal(s.git('release', 'rev-parse', 'HEAD'), s.released);
    assert.equal(s.git('origin.git', 'rev-parse', 'main'), before);
    assert.equal(s.git('origin.git', 'tag', '-l'), '');
  });
}

test('both sides moved planning apart: refused, the checkout is left clean', (t) => {
  const s = setup(t);
  s.bumpPointer('release', 'planning', '5');
  const head = s.git('release', 'rev-parse', 'HEAD');
  s.bumpPointer('other', 'planning', '2'); s.pushOther();
  assert.throws(() => pushRelease({ cwd: s.cwd, tag: 'v2' }), /could not merge/);
  assert.equal(s.git('release', 'rev-parse', 'HEAD'), head);
  assert.equal(s.git('release', 'ls-files', '-u'), '');
});

test('without a tag (repair): pushes main only', (t) => {
  const s = setup(t);
  s.bumpPointer('other', 'planning', '2'); s.pushOther();
  pushRelease({ cwd: s.cwd });
  assert.equal(s.git('origin.git', 'rev-parse', 'main'), s.git('release', 'rev-parse', 'HEAD'));
  assert.equal(s.git('origin.git', 'tag', '-l'), '');
});
