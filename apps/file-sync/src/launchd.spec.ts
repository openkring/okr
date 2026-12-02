import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AGENT_LABEL, BOOTSTRAP_ATTEMPTS, BOOTOUT_MAX_POLLS, installAgent, LaunchctlError, plistPath, plistText, uninstallAgent } from './launchd';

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
    const file = await installAgent({
      home, uid: 501, nodePath: '/n/node', scriptPath: '/s/main.js', sleep: async () => undefined,
      launchctl: async (a) => {
        calls.push(a);
        if (a[0] === 'print') throw new Error('not loaded');
      },
    });
    expect(file).toBe(path.join(home, 'Library/LaunchAgents/ch.kring.file-sync.plist'));
    expect(readFileSync(file, 'utf8')).toContain('/s/main.js');
    expect(calls).toEqual([['bootout', `gui/501/${AGENT_LABEL}`], ['print', `gui/501/${AGENT_LABEL}`], ['bootstrap', 'gui/501', file]]);
    expect(existsSync(path.join(home, 'Library/Logs/Kring'))).toBe(true);
  });

  it('replaces an agent that is already loaded (bootout fails the first time: ignored)', async () => {
    const calls: string[][] = [];
    await installAgent({
      home, uid: 501, nodePath: '/n', scriptPath: '/s', sleep: async () => undefined,
      launchctl: async (a) => {
        calls.push(a);
        if (a[0] === 'bootout' || a[0] === 'print') throw new Error('not loaded');
      },
    });
    expect(calls.map((c) => c[0])).toEqual(['bootout', 'print', 'bootstrap']);
  });

  it('uninstall boots the agent out and removes the plist, also when it was never loaded', async () => {
    await installAgent({ home, uid: 501, nodePath: '/n', scriptPath: '/s', sleep: async () => undefined, launchctl: async (a) => { if (a[0] === 'print') throw new Error('gone'); } });
    const calls: string[][] = [];
    await uninstallAgent({ home, uid: 501, launchctl: async (a) => { calls.push(a); throw new Error('not loaded'); } });
    expect(calls).toEqual([['bootout', `gui/501/${AGENT_LABEL}`]]);
    expect(existsSync(plistPath(home))).toBe(false);
  });

  // a running agent takes a moment to stop after bootout; bootstrapping it at once fails (seen 2026-12-02)
  describe('replacing a running agent', () => {
    const fake = (printsStillLoaded: number, bootstrapFailures: number) => {
      const calls: string[] = [];
      let prints = 0;
      let bootstraps = 0;
      const launchctl = async (a: string[]) => {
        calls.push(a[0]);
        if (a[0] === 'print' && ++prints > printsStillLoaded) throw new Error('gone');
        if (a[0] === 'bootstrap' && ++bootstraps <= bootstrapFailures) throw new Error('5: Input/output error');
      };
      const sleeps: number[] = [];
      return { calls, sleeps, env: { home, uid: 501, nodePath: '/n', scriptPath: '/s', launchctl, sleep: async (ms: number) => void sleeps.push(ms) } };
    };

    it('waits until the old agent is gone before bootstrapping', async () => {
      const f = fake(2, 0);
      await installAgent(f.env);
      expect(f.calls).toEqual(['bootout', 'print', 'print', 'print', 'bootstrap']);
      expect(f.sleeps.length).toBe(2);
    });

    it('stops waiting after the poll limit and bootstraps anyway', async () => {
      const f = fake(Number.POSITIVE_INFINITY, 0);
      await installAgent(f.env);
      expect(f.calls.filter((c) => c === 'print')).toHaveLength(BOOTOUT_MAX_POLLS);
      expect(f.calls.at(-1)).toBe('bootstrap');
    });

    it('retries a bootstrap launchd refuses while it is still busy', async () => {
      const f = fake(0, BOOTSTRAP_ATTEMPTS - 1);
      await expect(installAgent(f.env)).resolves.toBe(plistPath(home));
      expect(f.calls.filter((c) => c === 'bootstrap')).toHaveLength(BOOTSTRAP_ATTEMPTS);
    });

    it('gives up with LaunchctlError when every bootstrap fails', async () => {
      const f = fake(0, BOOTSTRAP_ATTEMPTS);
      await expect(installAgent(f.env)).rejects.toBeInstanceOf(LaunchctlError);
      expect(f.calls.filter((c) => c === 'bootstrap')).toHaveLength(BOOTSTRAP_ATTEMPTS);
    });
  });
});
