import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GroupCollection, SecurityActivityCollection, SecurityEventCollection, UserCollection } from '@okr/shared-models';
import type { SecurityEventHistoryEntry } from '@okr/shared-models';
import { FakeFirestore, FakeQuery } from './testing/firestore-fake';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()), getFirestore: () => dbRef.current,
}));
vi.mock('./denials', () => ({ recordDenial: vi.fn() }));
const log = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('firebase-functions/v2', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-functions/v2')>()), logger: log,
}));
vi.mock('../_shared/google-access-token', () => ({ googleAccessToken: async () => 'tok' }));
const bucket = vi.hoisted(() => ({ files: new Map<string, Buffer>(), save: vi.fn(), sign: vi.fn() }));
vi.mock('../_storage/private-bucket', () => ({
  privateBucket: () => ({
    file: (name: string) => ({
      name,
      save: async (buf: Buffer, opts: unknown) => { await bucket.save(name, opts); bucket.files.set(name, buf); },
      getSignedUrl: async (opts: unknown) => [await bucket.sign(name, opts)],
      delete: async () => { bucket.files.delete(name); },
    }),
  }),
}));

import { setLock } from './lock';
import { appendHistory, verifyHistory } from './history';
import { exportSecurityReport } from './security-report';

const FILES = ['README.md', 'summary.md', 'events.json', 'history.json', 'activity.json', 'activity.csv', 'context.json', 'platform-logs.json'];
const LOGGING = 'https://logging.googleapis.com/';
const OP = 'op1';
const eventPath = (k: string): string => `${SecurityEventCollection}/${k}`;
const fetchMock = vi.fn();
let db: FakeFirestore;

interface Result { path: string; sha256: string; sizeBytes: number; downloadUrl: string; expiresAt: string }
const call = (data: unknown, uid: string | undefined = OP): Promise<Result> =>
  (exportSecurityReport as unknown as { run: (r: unknown) => Promise<Result> }).run({
    data, app: { appId: 'x' }, auth: uid ? { uid, token: {} } : undefined,
    rawRequest: { headers: { 'x-forwarded-for': '198.51.100.7', 'user-agent': 'ua' } },
  });
const sha = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');
const historyOf = (path: string): SecurityEventHistoryEntry[] =>
  db.ids(`${path}/history`).map((id) => db.dump(`${path}/history/${id}`) as unknown as SecurityEventHistoryEntry);
const open = async (res: Result): Promise<Record<string, string>> => {
  const zip = await JSZip.loadAsync(bucket.files.get(res.path) as Buffer);
  const out: Record<string, string> = {};
  for (const name of Object.keys(zip.files)) out[name] = await zip.files[name].async('string');
  return out;
};
const activity = (id: string, at: string, over: Record<string, unknown> = {}): void =>
  db.seed(`${SecurityActivityCollection}/${id}`, {
    at, uid: 'u1', ip: '203.0.113.5', type: 'sessionStart', loginName: 'anna@x.ch', personKey: 'p1', hold: false, tenants: ['scs'],
    details: {}, before: {}, after: {}, ...over,
  });
const event = (id: string, over: Record<string, unknown> = {}): void =>
  db.seed(eventPath(id), {
    tenants: ['scs'], createdAt: '20261214111000', type: 'signInForeign', severity: 'high', score: 90, rules: ['country'], status: 'open',
    uid: 'u1', personKey: 'p1', loginName: 'anna@x.ch', ip: '203.0.113.5', country: 'US', asn: 7922, details: {}, activityKeys: ['a1'],
    legalHold: false, historyCount: 0, historyHash: '', ...over,
  });

beforeEach(() => {
  process.env['GCLOUD_PROJECT'] = 'p1';
  db = new FakeFirestore();
  dbRef.current = db;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-14T10:15:00.000Z'));
  bucket.files.clear();
  bucket.save.mockReset();
  bucket.sign.mockReset().mockResolvedValue('https://signed.example/x');
  for (const f of Object.values(log)) f.mockReset();
  fetchMock.mockReset().mockImplementation(async (url: string) => new Response(JSON.stringify(
    String(url).startsWith(LOGGING)
      ? { entries: [{ insertId: 'i1', logName: 'l', timestamp: '2026-12-13T00:00:00Z' }] }
      : { releases: [{ name: 'projects/p1/releases/cloud.firestore', rulesetName: 'projects/p1/rulesets/r1', updateTime: 't', other: 'x' }] },
  ), { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  db.seed(`${UserCollection}/${OP}`, { tenants: ['bka'], roles: { admin: true } });
  db.seed(`${UserCollection}/u1`, { tenants: ['scs'], personKey: 'p1', roles: { registered: true }, loginEmail: 'anna@x.ch', notes: 'PRIVATE-NOTE', fcmTokens: ['TOKEN-1'] });
  db.seed(`${UserCollection}/admin1`, { tenants: ['scs'], personKey: 'p9', roles: { admin: true } });
  db.seed(`${GroupCollection}/g1`, { name: 'Vorstand', tenants: ['scs'], adminKeys: ['p1'], notes: 'PRIVATE-NOTE' });
  db.seed('app-config/scs', { security: { allowedCountries: ['CH'], alertSeverity: 'low', extra: 'SECRET-X' }, apiKey: 'SECRET-KEY' });
  event('ev1');
  activity('a1', '2026-12-14T10:00:00.000Z');
  activity('a2', '2026-12-10T10:00:00.000Z', { type: 'export', ip: '198.51.100.1' });
  activity('a3', '2026-12-01T10:00:00.000Z'); // before the default window
  activity('b1', '2026-12-13T10:00:00.000Z', { uid: 'u2', ip: '192.0.2.1' }); // someone else
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('exportSecurityReport: the file', () => {
  it('holds the eight files and a matching manifest, at a path made of the time and the hash', async () => {
    const res = await call({ eventKeys: ['ev1'] });
    const stored = bucket.files.get(res.path) as Buffer;
    expect(res).toEqual({ path: `security-reports/20261214101500_${res.sha256.slice(0, 16)}.zip`, sha256: sha(stored), sizeBytes: stored.length,
      downloadUrl: 'https://signed.example/x', expiresAt: '2026-12-14T10:20:00.000Z' });
    const files = await open(res);
    expect(Object.keys(files).sort()).toEqual([...FILES, 'manifest.sha256'].sort());
    expect(files['manifest.sha256'].trimEnd().split('\n').sort()).toEqual(FILES.map((f) => `${sha(files[f])}  ${f}`).sort());
    expect(bucket.save).toHaveBeenCalledWith(res.path, expect.objectContaining({ contentType: 'application/zip', preconditionOpts: { ifGenerationMatch: 0 } }));
    expect(bucket.sign).toHaveBeenCalledWith(res.path, expect.objectContaining({ action: 'read', expires: Date.parse('2026-12-14T10:20:00.000Z') }));
  });

  it('holds the activities of the involved users and networks in the window, once each, oldest first', async () => {
    const files = await open(await call({ eventKeys: ['ev1'] }));
    const rows = JSON.parse(files['activity.json']) as { okey: string; hold: boolean }[];
    expect(rows.map((r) => r.okey)).toEqual(['a2', 'a1']);
    expect(files['activity.csv'].split('\r\n').filter(Boolean)).toHaveLength(3);
    expect(files['README.md']).toContain('2026-12-07T10:00:00.000Z');
  });

  it('adds the given users and networks and keeps to the given window', async () => {
    const files = await open(await call({ eventKeys: ['ev1'], uids: ['u2'], from: '2026-12-13T00:00:00Z', to: '2026-12-14T00:00:00Z' }));
    // a1 is linked to the event, so it is evidence also outside the window
    expect((JSON.parse(files['activity.json']) as { okey: string }[]).map((r) => r.okey)).toEqual(['b1', 'a1']);
  });

  it('follows the linked activities to users and networks the event does not name', async () => {
    event('ev1', { uid: '', ip: '', activityKeys: ['b1'] });
    const files = await open(await call({ eventKeys: ['ev1'] }));
    expect((JSON.parse(files['activity.json']) as { okey: string }[]).map((r) => r.okey)).toEqual(['b1']);
    expect((JSON.parse(files['context.json']) as { users: { uid: string }[] }).users.map((u) => u.uid)).toEqual(['u2']);
  });

  it('never reads the activities without a known network', async () => {
    event('ev1', { uid: '', ip: 'unknown', activityKeys: [] });
    activity('x1', '2026-12-14T09:00:00.000Z', { uid: '', ip: 'unknown' });
    expect(JSON.parse((await open(await call({ eventKeys: ['ev1'] })))['activity.json'])).toEqual([]);
  });

  it('defuses formulas in the CSV and quotes separators', async () => {
    activity('a1', '2026-12-14T10:00:00.000Z', { loginName: '=HYPERLINK("http://x","y")', userAgent: '+1', functionName: '-1', appVersion: '@a', country: '\tx', asnOrg: '\rx', target: 'a,"b"\nc' });
    const csv = (await open(await call({ eventKeys: ['ev1'] })))['activity.csv'];
    expect(csv).toContain(`"'=HYPERLINK(""http://x"",""y"")"`);
    for (const cell of [`"'+1"`, `"'-1"`, `"'@a"`, `"'\tx"`, `"'\rx"`, `"a,""b""\nc"`]) expect(csv).toContain(cell);
  });

  it('carries histories that verify, the one of the lock included', async () => {
    await appendHistory('ev1', { by: 'system:x', kind: 'created', text: 'erstellt', details: { b: '2', a: '1' } });
    await setLock({ readOnly: true, by: OP, reason: 'Verdacht', eventKey: 'ev1' });
    const h = JSON.parse((await open(await call({ eventKeys: ['ev1'] })))['history.json']) as {
      events: { eventKey: string; check: unknown; historyCount: number; historyHash: string; entries: { id: string; entry: Record<string, unknown> }[] }[];
      lock: { check: unknown; entries: unknown[] };
    };
    expect(h.lock).toMatchObject({ check: { ok: true }, entries: [{ id: '000001', entry: { by: OP } }] });
    const [ev] = h.events;
    expect(ev).toMatchObject({ eventKey: 'ev1', check: { ok: true }, historyCount: 2 });
    db.seed(eventPath('copy'), { historyCount: ev.historyCount, historyHash: ev.historyHash });
    for (const e of ev.entries) db.seed(`${eventPath('copy')}/history/${e.id}`, e.entry);
    expect(await verifyHistory('copy')).toEqual({ ok: true });
  });

  it('shows a broken history instead of hiding it', async () => {
    await setLock({ readOnly: true, by: OP, reason: 'Verdacht', eventKey: '' });
    await appendHistory('ev1', { by: 'system:x', kind: 'created', text: 'erstellt', details: {} });
    db.tamper('security/lock/history/000001', { text: 'anders' });
    db.tamper(`${eventPath('ev1')}/history/000001`, { text: 'anders' });
    const files = await open(await call({ eventKeys: ['ev1'] }));
    expect(JSON.parse(files['history.json'])).toMatchObject({ lock: { check: { ok: false, brokenAt: 1 } }, events: [{ check: { ok: false, brokenAt: 1 } }] });
    expect(files['summary.md']).toContain('beschädigt');
  });

  it('writes only the listed context fields', async () => {
    const files = await open(await call({ eventKeys: ['ev1'] }));
    const c = JSON.parse(files['context.json']);
    expect(c).toMatchObject({
      users: [{ uid: 'u1', found: true, personKey: 'p1', tenants: ['scs'], roles: ['registered'], groupAdminOf: [{ okey: 'g1', name: 'Vorstand', tenants: ['scs'] }] }],
      tenants: [{ tenantId: 'scs', admins: [{ uid: 'admin1', personKey: 'p9' }], security: { allowedCountries: ['CH'], alertSeverity: 'low' } }],
      rulesReleases: [{ name: 'projects/p1/releases/cloud.firestore', rulesetName: 'projects/p1/rulesets/r1', updateTime: 't' }],
    });
    expect(files['context.json']).not.toMatch(/SECRET|PRIVATE|TOKEN/);
    expect(c.rulesReleases[0]).not.toHaveProperty('other');
  });

  it('is complete, with the error noted, when the platform logs and the rules release cannot be read', async () => {
    fetchMock.mockImplementation(async () => new Response('no', { status: 403 }));
    const files = await open(await call({ eventKeys: ['ev1'] }));
    expect(JSON.parse(files['platform-logs.json'])).toMatchObject({ error: '403', entries: [] });
    expect(JSON.parse(files['context.json'])).toMatchObject({ rulesReleases: { error: '403' } });
    expect(files['README.md']).toContain('403');
  });

  it('says in the README which limit was reached', async () => {
    const whole = await open(await call({ eventKeys: ['ev1'] }));
    expect(whole['README.md']).toContain('Keine Obergrenze wurde erreicht');
    for (let i = 0; i < 20_100; i++) activity(`m${i}`, new Date(Date.parse('2026-12-12T00:00:00.000Z') + i).toISOString());
    const files = await open(await call({ eventKeys: ['ev1'] }));
    expect(JSON.parse(files['activity.json'])).toHaveLength(20_000);
    expect(files['README.md']).toContain('20 000 Aktivitäten');
  }, 60_000);
});

describe('exportSecurityReport: the order of things', () => {
  it('holds every event before it reads anything for the report', async () => {
    event('ev2', { uid: 'u2', ip: '192.0.2.1', activityKeys: ['b1'] });
    const heldAt: boolean[] = [];
    const bothHeld = (): boolean => ['ev1', 'ev2'].every((k) => db.dump(eventPath(k))?.['legalHold'] === true);
    const get = FakeQuery.prototype.get;
    vi.spyOn(FakeQuery.prototype, 'get').mockImplementation(function (this: FakeQuery) {
      if (!this.path.endsWith(SecurityActivityCollection)) heldAt.push(bothHeld());
      return get.call(this);
    });
    const files = await open(await call({ eventKeys: ['ev1', 'ev2'] }));
    expect(heldAt.length).toBeGreaterThan(3);
    expect(heldAt.every(Boolean)).toBe(true);
    const rows = JSON.parse(files['activity.json']) as { hold: boolean }[];
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.hold)).toBe(true);
    expect((JSON.parse(files['events.json']) as { legalHold: boolean }[]).every((e) => e.legalHold)).toBe(true);
  });

  it('writes nothing when a hold fails', async () => {
    event('ev2', { uid: 'u2', activityKeys: [] });
    const batch = db.batch.bind(db);
    let n = 0;
    vi.spyOn(db, 'batch').mockImplementation(() => {
      const b = batch();
      if (++n === 2) b.commit = async () => { throw Object.assign(new Error('u2 203.0.113.5'), { code: 14 }); };
      return b;
    });
    await expect(call({ eventKeys: ['ev1', 'ev2'] })).rejects.toMatchObject({ code: 'internal' });
    expect(bucket.save).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(historyOf(eventPath('ev1')).map((h) => h.kind)).toEqual(['legalHold']);
  });

  it('records the export in the history of every event and as one activity', async () => {
    event('ev2', { uid: 'u2', activityKeys: ['b1'] });
    const before = db.ids(SecurityActivityCollection);
    const events = db.ids(SecurityEventCollection);
    const res = await call({ eventKeys: ['ev1', 'ev2', 'ev1'] });
    for (const k of ['ev1', 'ev2']) {
      const entries = historyOf(eventPath(k)).filter((h) => h.kind === 'reportExported');
      expect(entries).toEqual([expect.objectContaining({ by: OP, details: expect.objectContaining({ sha256: res.sha256, path: res.path }) })]);
      expect(await verifyHistory(k)).toEqual({ ok: true });
    }
    const added = db.ids(SecurityActivityCollection).filter((id) => !before.includes(id)).map((id) => db.dump(`${SecurityActivityCollection}/${id}`));
    expect(added).toEqual([expect.objectContaining({
      type: 'export', uid: OP, tenants: ['bka'], functionName: 'exportSecurityReport', ip: '198.51.100.7', userAgent: 'ua', target: res.path,
      details: { kind: 'zip', feature: 'security', pii: 'true' },
    })]);
    expect(db.ids(SecurityEventCollection)).toEqual(events); // no event about our own report
  });

  it('gives a second export its own file and entry', async () => {
    const one = await call({ eventKeys: ['ev1'] });
    vi.setSystemTime(new Date('2026-12-14T10:16:00.000Z'));
    const two = await call({ eventKeys: ['ev1'] });
    expect(two.path).not.toBe(one.path);
    expect(bucket.files.size).toBe(2);
    expect(historyOf(eventPath('ev1')).filter((h) => h.kind === 'reportExported')).toHaveLength(2);
  });

  it('deletes the file and fails when one history entry cannot be written, and leaves no entry behind', async () => {
    event('ev2', { uid: 'u2', activityKeys: [] });
    bucket.sign.mockImplementation(async () => { db.remove(eventPath('ev2')); return 'https://signed.example/x'; });
    await expect(call({ eventKeys: ['ev1', 'ev2'] })).rejects.toMatchObject({ code: 'internal' });
    expect(bucket.files.size).toBe(0);
    expect(historyOf(eventPath('ev1')).some((h) => h.kind === 'reportExported')).toBe(false);
  });

  it('deletes the file when the upload fails after the file was written', async () => {
    bucket.save.mockImplementation(async (name: string) => { bucket.files.set(name, Buffer.from('x')); throw Object.assign(new Error('x'), { code: 412 }); });
    await expect(call({ eventKeys: ['ev1'] })).rejects.toMatchObject({ code: 'internal' });
    expect(bucket.files.size).toBe(0);
  });

  it('deletes the file when no download link can be made', async () => {
    bucket.sign.mockRejectedValue(new Error('no'));
    await expect(call({ eventKeys: ['ev1'] })).rejects.toMatchObject({ code: 'internal' });
    expect(bucket.files.size).toBe(0);
  });

  it('logs no uid, email, address or content', async () => {
    await call({ eventKeys: ['ev1'] });
    bucket.save.mockRejectedValue(new Error('u1 anna@x.ch'));
    await expect(call({ eventKeys: ['ev1'] })).rejects.toMatchObject({ code: 'internal' });
    const lines = JSON.stringify(Object.values(log).flatMap((f) => f.mock.calls));
    expect(lines).not.toMatch(/u1|op1|anna|203\.0|198\.51|signed\.example/);
  });
});

describe('exportSecurityReport: who and what', () => {
  it.each([['admin1', 'permission-denied'], ['', 'unauthenticated']])('refuses %s', async (uid, code) => {
    await expect((exportSecurityReport as unknown as { run: (r: unknown) => Promise<unknown> }).run({
      data: { eventKeys: ['ev1'] }, app: { appId: 'x' }, auth: uid ? { uid, token: {} } : undefined, rawRequest: { headers: {} },
    })).rejects.toMatchObject({ code });
    expect(db.dump(eventPath('ev1'))?.['legalHold']).toBe(false);
    expect(bucket.sign).not.toHaveBeenCalled();
  });

  it('refuses an unknown event before any hold', async () => {
    await expect(call({ eventKeys: ['ev1', 'nope'] })).rejects.toMatchObject({ code: 'not-found' });
    expect(db.dump(eventPath('ev1'))?.['legalHold']).toBe(false);
    expect(historyOf(eventPath('ev1'))).toEqual([]);
  });

  const many = (n: number, f: (i: number) => string): string[] => Array.from({ length: n }, (_, i) => f(i));
  it.each([
    [undefined], [{}], [{ eventKeys: [] }], [{ eventKeys: 'ev1' }], [{ eventKeys: ['a/b'] }], [{ eventKeys: [7] }], [{ eventKeys: many(21, (i) => `e${i}`) }],
    [{ eventKeys: ['ev1'], from: 'gestern' }], [{ eventKeys: ['ev1'], from: 7 }], [{ eventKeys: ['ev1'], from: '2026-12-01' }],
    [{ eventKeys: ['ev1'], from: '2026-02-30T00:00:00Z' }], [{ eventKeys: ['ev1'], from: '2026-12-02T00:00:00Z', to: '2026-12-01T00:00:00Z' }],
    [{ eventKeys: ['ev1'], from: '2026-12-15T00:00:00Z' }], [{ eventKeys: ['ev1'], from: '2025-11-01T00:00:00Z' }],
    [{ eventKeys: ['ev1'], uids: ['a/b'] }], [{ eventKeys: ['ev1'], uids: 'u1' }], [{ eventKeys: ['ev1'], uids: many(51, (i) => `u${i}`) }],
    [{ eventKeys: ['ev1'], ips: ['1.2.3'] }], [{ eventKeys: ['ev1'], ips: many(51, (i) => `192.0.2.${i}`) }],
  ])('refuses the input %j without a hold', async (data) => {
    await expect(call(data)).rejects.toMatchObject({ code: 'invalid-argument' });
    expect(db.dump(eventPath('ev1'))?.['legalHold']).toBe(false);
  });

  it('reads at most 400 days back by default', async () => {
    activity('a1', '2025-01-01T00:00:00.000Z');
    expect((await open(await call({ eventKeys: ['ev1'] })))['README.md']).toContain('2025-11-09T10:15:00.000Z');
  });

  it('lies under a prefix that no client can read in the private bucket', () => {
    const rules = readFileSync(join(__dirname, '../../../../storage-private.rules'), 'utf8').replace(/\/\/.*$/gm, '');
    expect(rules).not.toContain('security-reports');
    expect(rules).toMatch(/match \/\{all=\*\*\} \{\s*allow read, write: if false;\s*\}/);
    const paths = [...rules.matchAll(/^\s*match (\/\S+) \{/gm)].map((m) => m[1]).filter((p) => p !== '/{all=**}' && p !== '/b/{bucket}/o');
    expect(paths.filter((p) => /^\/\{/.test(p))).toEqual([]); // no other rule has a wildcard as its first segment
  });
});
