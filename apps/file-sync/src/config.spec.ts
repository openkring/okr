import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ConfigError, expandHome, keychainAccount, loadConfig, parseConfig, saveConfig } from './config';

const FIREBASE = {
  apiKey: 'api-key',
  authDomain: 'demo.firebaseapp.com',
  projectId: 'demo',
  storageBucket: 'demo.appspot.com',
  appId: '1:1:web:filesync',
};

function entry(tenantId: string, extra: Record<string, unknown> = {}) {
  return { tenantId, email: `${tenantId}@example.test`, firebase: FIREBASE, ...extra };
}

describe('expandHome', () => {
  it('expands a leading tilde', () => {
    expect(expandHome('~/Kring', '/Users/anna')).toBe('/Users/anna/Kring');
    expect(expandHome('~', '/Users/anna')).toBe('/Users/anna');
  });

  it('leaves other paths alone', () => {
    expect(expandHome('/Volumes/Data/Kring', '/Users/anna')).toBe('/Volumes/Data/Kring');
    expect(expandHome('~other/Kring', '/Users/anna')).toBe('~other/Kring');
  });
});

describe('parseConfig', () => {
  const noTenantFolders = () => false;

  it('expands the root and keeps the entries', () => {
    const config = parseConfig({ root: '~/Kring', tenants: [entry('scs'), entry('bka', { paused: true })] }, '/Users/anna', noTenantFolders);
    expect(config.root).toBe('/Users/anna/Kring');
    expect(config.tenants.map((t) => [t.tenantId, t.email, t.paused === true])).toEqual([
      ['scs', 'scs@example.test', false],
      ['bka', 'bka@example.test', true],
    ]);
    expect(config.tenants[0].firebase).toEqual(FIREBASE);
  });

  it('normalises the root (no trailing slash, no dot segments)', () => {
    expect(parseConfig({ root: '~/Kring/./x/../', tenants: [] }, '/Users/anna', noTenantFolders).root).toBe('/Users/anna/Kring');
  });

  it('rejects a duplicate tenantId', () => {
    expect(() => parseConfig({ root: '~/Kring', tenants: [entry('scs'), entry('scs')] }, '/Users/anna', noTenantFolders)).toThrow(ConfigError);
    expect(() => parseConfig({ root: '~/Kring', tenants: [entry('scs'), entry('scs')] }, '/Users/anna', noTenantFolders)).toThrow(/scs/);
  });

  it('rejects a relative root', () => {
    expect(() => parseConfig({ root: 'Kring', tenants: [] }, '/Users/anna', noTenantFolders)).toThrow(ConfigError);
  });

  it('rejects a root inside a tenant folder (one holding a .file-sync state directory)', () => {
    const isTenantFolder = (dir: string) => dir === '/Users/anna/Kring/scs';
    expect(() => parseConfig({ root: '~/Kring/scs/Neu', tenants: [entry('bka')] }, '/Users/anna', isTenantFolder)).toThrow(ConfigError);
    expect(() => parseConfig({ root: '~/Kring/scs', tenants: [entry('bka')] }, '/Users/anna', isTenantFolder)).toThrow(ConfigError);
    expect(parseConfig({ root: '~/Kring', tenants: [entry('scs')] }, '/Users/anna', isTenantFolder).root).toBe('/Users/anna/Kring');
  });

  it('rejects a tenantId that is not a plain folder name', () => {
    for (const bad of ['', '.', '..', 'a/b', '.file-sync', 'a b']) {
      expect(() => parseConfig({ root: '~/Kring', tenants: [entry(bad)] }, '/Users/anna', noTenantFolders)).toThrow(ConfigError);
    }
  });

  it('rejects a missing email and a missing Firebase web config field', () => {
    expect(() => parseConfig({ root: '~/Kring', tenants: [{ tenantId: 'scs', firebase: FIREBASE }] }, '/Users/anna', noTenantFolders)).toThrow(/email/);
    const withoutAppId: Partial<typeof FIREBASE> = { ...FIREBASE };
    delete withoutAppId.appId;
    expect(() => parseConfig({ root: '~/Kring', tenants: [{ tenantId: 'scs', email: 'a@b.ch', firebase: withoutAppId }] }, '/Users/anna', noTenantFolders)).toThrow(/appId/);
  });

  it('keeps emulator hosts for tests', () => {
    const config = parseConfig(
      { root: '/tmp/k', tenants: [entry('scs', { firebase: { ...FIREBASE, emulator: { auth: '127.0.0.1:9099', firestore: '127.0.0.1:8080' } } })] },
      '/Users/anna',
      noTenantFolders,
    );
    expect(config.tenants[0].firebase.emulator).toEqual({ auth: '127.0.0.1:9099', firestore: '127.0.0.1:8080' });
  });

  it('rejects something that is not a config object', () => {
    expect(() => parseConfig(null, '/Users/anna', noTenantFolders)).toThrow(ConfigError);
    expect(() => parseConfig({ root: '~/Kring' }, '/Users/anna', noTenantFolders)).toThrow(ConfigError);
  });
});

describe('keychainAccount', () => {
  it('is <tenantId>:<email>', () => {
    expect(keychainAccount({ tenantId: 'scs', email: 'anna@example.test' })).toBe('scs:anna@example.test');
  });
});

describe('loadConfig', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'file-sync-config-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('reads and validates the file, expanding ~ in the file path too', () => {
    const file = join(dir, 'file-sync.json');
    writeFileSync(file, JSON.stringify({ root: join(dir, 'Kring'), tenants: [entry('scs')] }));
    expect(loadConfig(file).tenants[0].tenantId).toBe('scs');
    expect(loadConfig('~/file-sync.json', dir).tenants[0].tenantId).toBe('scs');
  });

  it('finds a real tenant folder on disk by its .file-sync directory', () => {
    mkdirSync(join(dir, 'Kring', 'scs', '.file-sync'), { recursive: true });
    const file = join(dir, 'file-sync.json');
    writeFileSync(file, JSON.stringify({ root: join(dir, 'Kring', 'scs', 'Kring2'), tenants: [entry('bka')] }));
    expect(() => loadConfig(file)).toThrow(ConfigError);
  });

  it('rejects a root that reaches a tenant folder through a symlink', () => {
    // The link points BELOW the tenant folder: no ancestor of the written path holds .file-sync.
    mkdirSync(join(dir, 'Kring', 'scs', '.file-sync'), { recursive: true });
    mkdirSync(join(dir, 'Kring', 'scs', 'Projekte'), { recursive: true });
    symlinkSync(join(dir, 'Kring', 'scs', 'Projekte'), join(dir, 'link'));
    const file = join(dir, 'file-sync.json');
    writeFileSync(file, JSON.stringify({ root: join(dir, 'link'), tenants: [entry('bka')] }));
    expect(() => loadConfig(file)).toThrow(ConfigError);
    // also when the root below the symlink does not exist yet
    writeFileSync(file, JSON.stringify({ root: join(dir, 'link', 'Neu', 'Kring'), tenants: [entry('bka')] }));
    expect(() => loadConfig(file)).toThrow(ConfigError);
  });

  it('accepts a symlinked root that leads somewhere harmless', () => {
    mkdirSync(join(dir, 'Daten'), { recursive: true });
    symlinkSync(join(dir, 'Daten'), join(dir, 'link'));
    const file = join(dir, 'file-sync.json');
    writeFileSync(file, JSON.stringify({ root: join(dir, 'link'), tenants: [entry('bka')] }));
    expect(loadConfig(file).root).toBe(join(dir, 'link'));
  });

  it('reports a file that is not JSON as a ConfigError', () => {
    const file = join(dir, 'file-sync.json');
    writeFileSync(file, '{ nope');
    expect(() => loadConfig(file)).toThrow(ConfigError);
  });
});

describe('saveConfig', () => {
  it('writes a file that loadConfig reads back, keeping only paused: true', () => {
    const dir = mkdtempSync(join(tmpdir(), 'file-sync-save-'));
    try {
      const file = join(dir, 'sub/file-sync.json');
      const config = parseConfig({ root: '/Users/anna/Kring', tenants: [entry('scs', { paused: true }), entry('gss', { paused: false })] }, '/Users/anna');
      saveConfig(config, file, dir);
      expect(loadConfig(file, dir)).toEqual(config);
      expect(JSON.parse(readFileSync(file, 'utf8')).tenants[1]).not.toHaveProperty('paused');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
