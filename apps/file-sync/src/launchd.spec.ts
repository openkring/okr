import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AGENT_LABEL, installAgent, plistPath, plistText, uninstallAgent } from './launchd';

let home: string;
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), 'file-sync-launchd-'));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe('plistText', () => {
  const text = plistText({ nodePath: '/opt/node 22/bin/node', scriptPath: '/Users/a&b/dist/main.js', logDir: '/Users/x/Library/Logs/Kring' });

  it('starts node with the bundled script and the run argument, at load, and keeps it alive', () => {
    expect(text).toContain(`<string>${AGENT_LABEL}</string>`);
    expect(text).toMatch(/<array>\s*<string>\/opt\/node 22\/bin\/node<\/string>\s*<string>\/Users\/a&amp;b\/dist\/main\.js<\/string>\s*<string>run<\/string>\s*<\/array>/);
    expect(text).toMatch(/<key>RunAtLoad<\/key>\s*<true\/>/);
    expect(text).toMatch(/<key>KeepAlive<\/key>\s*<true\/>/);
  });

  it('escapes < and " in paths', () => {
    const t = plistText({ nodePath: '/a<b/node', scriptPath: '/c"d/main.js', logDir: '/l' });
    expect(t).toContain('/a&lt;b/node');
    expect(t).toContain('/c&quot;d/main.js');
    expect(t).not.toContain('/a<b');
  });

  it('sends stdout and stderr into the log directory', () => {
    expect(text).toContain('<key>StandardOutPath</key>');
    expect(text).toContain('/Users/x/Library/Logs/Kring/file-sync.out.log');
    expect(text).toContain('/Users/x/Library/Logs/Kring/file-sync.err.log');
  });
});

describe('installAgent / uninstallAgent', () => {
  it('writes the plist below the given home and bootstraps it for the user', async () => {
    const calls: string[][] = [];
    const file = await installAgent({ home, uid: 501, nodePath: '/n/node', scriptPath: '/s/main.js', launchctl: async (a) => void calls.push(a) });
    expect(file).toBe(path.join(home, 'Library/LaunchAgents/ch.kring.file-sync.plist'));
    expect(readFileSync(file, 'utf8')).toContain('/s/main.js');
    expect(calls).toEqual([['bootout', `gui/501/${AGENT_LABEL}`], ['bootstrap', 'gui/501', file]]);
    expect(existsSync(path.join(home, 'Library/Logs/Kring'))).toBe(true);
  });

  it('replaces an agent that is already loaded (bootout fails the first time: ignored)', async () => {
    const calls: string[][] = [];
    await installAgent({
      home, uid: 501, nodePath: '/n', scriptPath: '/s',
      launchctl: async (a) => {
        calls.push(a);
        if (a[0] === 'bootout') throw new Error('not loaded');
      },
    });
    expect(calls.map((c) => c[0])).toEqual(['bootout', 'bootstrap']);
  });

  it('uninstall boots the agent out and removes the plist, also when it was never loaded', async () => {
    await installAgent({ home, uid: 501, nodePath: '/n', scriptPath: '/s', launchctl: async () => undefined });
    const calls: string[][] = [];
    await uninstallAgent({ home, uid: 501, launchctl: async (a) => { calls.push(a); throw new Error('not loaded'); } });
    expect(calls).toEqual([['bootout', `gui/501/${AGENT_LABEL}`]]);
    expect(existsSync(plistPath(home))).toBe(false);
  });
});
