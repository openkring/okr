import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { TenantEntry } from './config';
import { type Daemon, type DaemonSync, readStatusFile, startDaemon } from './daemon';

const FIREBASE = { apiKey: 'k', authDomain: 'a', projectId: 'p', storageBucket: 'b', appId: '1' };

let home: string;
let events: string[];
let daemons: Daemon[];
const configPath = () => path.join(home, 'cfg/file-sync.json');
const root = () => path.join(home, 'Kring');

function config(tenants: object[]) {
  mkdirSync(path.dirname(configPath()), { recursive: true });
  writeFileSync(configPath(), JSON.stringify({ root: root(), tenants }));
}
const tenant = (id: string, extra: object = {}) => ({ tenantId: id, email: `${id}@x.ch`, firebase: FIREBASE, ...extra });

function start(): Daemon {
  const daemon = startDaemon({
    configPath: configPath(),
    home,
    pollMs: 3_600_000,
    pid: 4242,
    now: () => 777,
    logger: { line: (t, m) => void events.push(`log ${t} ${m}`) },
    createSync: (entry: TenantEntry) => {
      const sync: DaemonSync = {
        start: async () => void events.push(`start ${entry.tenantId}`),
        stop: async () => void events.push(`stop ${entry.tenantId}`),
        resume: async () => void events.push(`resume ${entry.tenantId}`),
        reloadState: async () => void events.push(`reload ${entry.tenantId}`),
        status: () => ({ conflicts: ['c'], rejected: [], refused: [] }),
      };
      return { sync, close: async () => void events.push(`close ${entry.tenantId}`) };
    },
  });
  daemons.push(daemon);
  return daemon;
}

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), 'file-sync-daemon-'));
  events = [];
  daemons = [];
});
afterEach(async () => {
  for (const d of daemons) await d.stop();
  rmSync(home, { recursive: true, force: true });
});

describe('daemon', () => {
  it('starts the tenants that are not paused and writes the status file', async () => {
    config([tenant('scs'), tenant('kring', { paused: true })]);
    const d = start();
    await d.tick();
    expect(events.filter((e) => !e.startsWith('log'))).toEqual(['start scs']);
    expect(existsSync(path.join(root(), 'kring'))).toBe(false);
    expect(readStatusFile(configPath(), home)).toEqual({ pid: 4242, updatedAt: 777, tenants: { scs: { conflicts: ['c'], rejected: [], refused: [] } } });
  });

  it('does not create a missing tenant folder: the real engine pauses with root-missing', async () => {
    const { createLocalAdapter } = await import('./local/local-adapter');
    const { TenantSync } = await import('./engine/tenant-sync');
    const { FakeRemoteAdapter } = await import('./testing/fake-remote-adapter');
    config([tenant('scs')]);
    const engines: InstanceType<typeof TenantSync>[] = [];
    const d = startDaemon({
      configPath: configPath(), home, pollMs: 3_600_000, logger: { line: () => undefined },
      createSync: (entry, cfg) => {
        const sync = new TenantSync({
          tenantId: entry.tenantId,
          remote: new FakeRemoteAdapter({ uid: 'u', personKey: 'p', firstName: 'A', lastName: 'B', roles: { registered: true }, tenantId: 'scs' }, 'scs'),
          local: createLocalAdapter({ tenantRoot: path.join(cfg.root, entry.tenantId), osascript: async () => undefined }),
        });
        engines.push(sync);
        return { sync, close: async () => undefined };
      },
    });
    daemons.push(d);
    await d.tick();
    await engines[0].reconcileNow();
    expect(engines[0].status().paused).toBe('root-missing');
    expect(existsSync(path.join(root(), 'scs'))).toBe(false);
  });

  it('follows the config: pause stops a tenant, resume starts it again, a removed tenant stops', async () => {
    config([tenant('scs'), tenant('kring')]);
    const d = start();
    await d.tick();
    config([tenant('scs', { paused: true }), tenant('kring')]);
    await d.tick();
    expect(events).toContain('stop scs');
    expect(events).toContain('close scs');
    config([tenant('scs')]);
    await d.tick();
    expect(events.filter((e) => e.startsWith('start')).length).toBe(3);
    expect(events).toContain('stop kring');
  });

  it('does not recreate a tenant folder that vanished while running', async () => {
    config([tenant('scs')]);
    mkdirSync(path.join(root(), 'scs'), { recursive: true });
    const d = start();
    await d.tick();
    rmSync(path.join(root(), 'scs'), { recursive: true });
    await d.tick();
    expect(existsSync(path.join(root(), 'scs'))).toBe(false);
  });

  it('takes the resume and reload markers, acts on them, and deletes them', async () => {
    config([tenant('scs')]);
    const d = start();
    await d.tick();
    const dir = path.join(root(), 'scs/.file-sync');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'resume.request'), '');
    writeFileSync(path.join(dir, 'reload.request'), '');
    await d.tick();
    expect(events).toContain('resume scs');
    expect(events).toContain('reload scs');
    expect(existsSync(path.join(dir, 'resume.request'))).toBe(false);
    expect(existsSync(path.join(dir, 'reload.request'))).toBe(false);
  });

  it('keeps running what runs when the config becomes unreadable, and logs it once', async () => {
    config([tenant('scs')]);
    const d = start();
    await d.tick();
    writeFileSync(configPath(), '{not json');
    await d.tick();
    await d.tick();
    expect(events).not.toContain('stop scs');
    expect(events.filter((e) => e.startsWith('log - config'))).toHaveLength(1);
  });

  it('stop stops every tenant and removes the status file', async () => {
    config([tenant('scs')]);
    const d = start();
    await d.tick();
    await d.stop();
    expect(events).toContain('stop scs');
    expect(readStatusFile(configPath(), home)).toBeUndefined();
    expect(readFileSync(configPath(), 'utf8')).toContain('scs');
  });
});
