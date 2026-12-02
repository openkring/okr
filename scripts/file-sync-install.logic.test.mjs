import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildEnv, installPaths, isFreshBuild, pathHint, shimText, shouldReinstallAgent } from './file-sync-install.logic.mjs';

test('installPaths puts the program next to the Kring settings and the shim in ~/.local/bin', () => {
  assert.deepEqual(installPaths('/Users/x'), {
    binDir: '/Users/x/Library/Application Support/Kring/bin',
    mainJs: '/Users/x/Library/Application Support/Kring/bin/main.js',
    shimDir: '/Users/x/.local/bin',
    shim: '/Users/x/.local/bin/file-sync',
    plist: '/Users/x/Library/LaunchAgents/ch.kring.file-sync.plist',
  });
});

test('shimText runs main.js with the given node, both quoted, passing all arguments', () => {
  const text = shimText('/opt/node', '/a b/main.js');
  assert.ok(text.startsWith('#!/bin/sh\n'));
  assert.ok(text.includes('exec "/opt/node" "/a b/main.js" "$@"'));
});

test('pathHint is silent when the shim folder is on PATH', () => {
  assert.equal(pathHint('/usr/bin:/Users/x/.local/bin', '/Users/x/.local/bin'), undefined);
  assert.equal(pathHint('/usr/bin:/Users/x/.local/bin/', '/Users/x/.local/bin'), undefined);
});

test('pathHint gives the line for ~/.zshrc when the shim folder is missing from PATH', () => {
  const hint = pathHint('/usr/bin', '/Users/x/.local/bin');
  assert.equal(typeof hint, 'string');
  assert.ok(hint.includes('export PATH="$HOME/.local/bin:$PATH"'));
});

test('shouldReinstallAgent only when the launchd agent is installed', () => {
  assert.equal(shouldReinstallAgent(false), false);
  assert.equal(shouldReinstallAgent(true), true);
});

test('buildEnv drops NX_WORKSPACE_ROOT_PATH so nx builds this checkout, and keeps the rest', () => {
  const env = buildEnv({ PATH: '/usr/bin', NX_WORKSPACE_ROOT_PATH: '/other/checkout' });
  assert.equal('NX_WORKSPACE_ROOT_PATH' in env, false);
  assert.equal(env.PATH, '/usr/bin');
});

test('buildEnv turns the nx daemon off: a stale shared daemon fails the project graph', () => {
  assert.equal(buildEnv({ PATH: '/usr/bin' }).NX_DAEMON, 'false');
  assert.equal(buildEnv({ NX_DAEMON: 'true' }).NX_DAEMON, 'false');
});

test('isFreshBuild accepts only a main.js written after the build started', () => {
  assert.equal(isFreshBuild(2000, 1000), true);
  assert.equal(isFreshBuild(999, 1000), false);
  assert.equal(isFreshBuild(undefined, 1000), false);
});
