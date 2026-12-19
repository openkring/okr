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

import { resetStepUpCache } from '../_shared/step-up';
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
  resetStepUpCache();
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
  db.seed('app-config/scs', { security: { allowedCountries: ['CH'], alertSeverity: 'low', blockForeignSignIn: true, extra: 'SECRET-X' }, apiKey: 'SECRET-KEY' });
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
    expect(bucket.sign).toHaveBeenCalledWith(res.path, expect.objectContaining({ version: 'v4', action: 'read', expires: Date.parse('2026-12-14T10:20:00.000Z') }));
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
    activity('a1', '2026-12-14T10:00:00.000Z', { loginName: '=HYPERLINK("http://x","y")', userAgent: '+1', functionName: '-1', appVersion: '@a', country: '\tx', asnOrg: '\rx', sessionKey: '\n=1', target: 'a,"b"\nc' });
    const csv = (await open(await call({ eventKeys: ['ev1'] })))['activity.csv'];
    expect(csv).toContain(`"'=HYPERLINK(""http://x"",""y"")"`);
    for (const cell of [`"'+1"`, `"'-1"`, `"'@a"`, `"'\tx"`, `"'\rx"`, `"'\n=1"`, `"a,""b""\nc"`]) expect(csv).toContain(cell);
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
      tenants: [{ tenantId: 'scs', admins: [{ uid: 'admin1', personKey: 'p9' }], security: { allowedCountries: ['CH'], alertSeverity: 'low', blockForeignSignIn: true } }],
      rulesReleases: [{ name: 'projects/p1/releases/cloud.firestore', rulesetName: 'projects/p1/rulesets/r1', updateTime: 't' }],
    });
    expect(files['context.json']).not.toMatch(/SECRET|PRIVATE|TOKEN/);
    expect(c.rulesReleases[0]).not.toHaveProperty('other');
  });

  it('is complete, with the error noted, when the platform logs and the rules release cannot be read', async () => {
    fetchMock.mockImplementation(async () => new Response('no', { status: 403 }));
    const files = await open(await call({ eventKeys: ['ev1'] }));
    expect(JSON.parse(files['platform-logs.json'])).toEqual({
      from: '2026-12-07T10:00:00.000Z', to: '2026-12-14T10:15:00.000Z', entries: [],
      searches: [{ name: 'ip', entries: 0, error: '403' }, { name: 'uid', entries: 0, error: '403' }],
      adminActivity: { entries: [], searches: [{ name: 'account', entries: 0, error: '403' }] },
    });
    expect(JSON.parse(files['context.json'])).toMatchObject({ rulesReleases: { error: '403' } });
    expect(files['README.md']).toContain('Dieser Bericht ist nicht vollständig');
    expect(files['README.md']).toContain('Suche nach Konten: 0 Einträge, unvollständig, Fehler `403`');
    expect(files['README.md']).toContain('Stand der Regeln: konnte nicht gelesen werden (Fehler 403)');
  });

  it('says in the README which limit was reached', async () => {
    const whole = await open(await call({ eventKeys: ['ev1'] }));
    expect(whole['README.md']).toContain('Keine Obergrenze wurde erreicht');
    for (let i = 0; i < 20_100; i++) activity(`m${i}`, new Date(Date.parse('2026-12-12T00:00:00.000Z') + i).toISOString());
    const files = await open(await call({ eventKeys: ['ev1'] }));
    expect(JSON.parse(files['activity.json'])).toHaveLength(20_000);
    expect(files['README.md']).toContain('20 000 Aktivitäten');
    expect(files['README.md']).not.toContain('Keine Obergrenze wurde erreicht');
  }, 60_000);
});

describe('exportSecurityReport: what is missing or not protected', () => {
  const readme = async (data: unknown): Promise<string> => (await open(await call(data)))['README.md'];
  const T0 = Date.parse('2026-12-14T10:15:00.000Z');
  /** Sets the clock to `seconds` after the start as soon as `when` is true for a query. */
  const jump = (seconds: number, when: (q: FakeQuery) => boolean): void => {
    const get = FakeQuery.prototype.get;
    vi.spyOn(FakeQuery.prototype, 'get').mockImplementation(function (this: FakeQuery) {
      if (when(this)) vi.setSystemTime(T0 + seconds * 1000);
      return get.call(this);
    });
  };
  const isHeld = (k: string): boolean => db.dump(eventPath(k))?.['legalHold'] === true;

  it('reads every user before a noisy one gets more, and names the noisy one with the time from which it is complete', async () => {
    for (let i = 0; i < 20_100; i++) activity(`m${i}`, new Date(Date.parse('2026-12-12T00:00:00.000Z') + i).toISOString());
    activity('q1', '2026-12-08T00:00:00.000Z', { uid: 'u2', ip: '' });
    const files = await open(await call({ eventKeys: ['ev1'], uids: ['u2'] }));
    const rows = JSON.parse(files['activity.json']) as { okey: string; at: string }[];
    expect(rows.map((r) => r.okey)).toContain('q1');
    const since = /Konto `u1`: lückenlos nur für die Zeit nach `([^`]+)`/.exec(files['README.md'])?.[1] ?? '';
    expect(since > '2026-12-12T00:00:00.000Z').toBe(true);
    const all = Array.from({ length: 20_100 }, (_, i) => new Date(Date.parse('2026-12-12T00:00:00.000Z') + i).toISOString());
    expect(rows.filter((r) => r.okey.startsWith('m') && r.at > since)).toHaveLength(all.filter((at) => at > since).length);
    expect(files['README.md']).toContain('Dieser Bericht ist nicht vollständig');
    expect(files['README.md']).not.toMatch(/Konto `u2`: (lückenlos|nicht gelesen)/);
  }, 60_000);

  it('reads at most 200 networks and names the others as not read', async () => {
    const keys = Array.from({ length: 200 }, (_, i) => `n${i}`);
    keys.forEach((k, i) => activity(k, '2026-12-14T09:00:00.000Z', { uid: '', ip: `192.0.2.${i}` }));
    event('ev1', { activityKeys: keys });
    const text = await readme({ eventKeys: ['ev1'] });
    expect(text).toContain('Nur die ersten 200 Netzwerkadressen wurden gelesen');
    expect(text).toContain('Netzwerkadresse `192.0.2.199`: nicht gelesen');
    expect(text).not.toContain('Netzwerkadresse `192.0.2.198`: nicht gelesen');
  });

  it('counts the size in UTF-8 bytes and says that it was reached', async () => {
    const details = { text: '日'.repeat(100_000) };
    for (let i = 0; i < 130; i++) activity(`s${i}`, `2026-12-13T10:00:00.${String(i).padStart(3, '0')}Z`, { details });
    const files = await open(await call({ eventKeys: ['ev1'] }));
    const bytes = Buffer.byteLength(files['activity.json']) + Buffer.byteLength(files['activity.csv']);
    expect(bytes).toBeLessThan(50_100_000);
    expect(bytes).toBeGreaterThan(49_000_000);
    expect(files['README.md']).toContain('Obergrenze für die Datenmenge der Aktivitäten');
    expect(files['README.md']).toContain('Konto `u1`: lückenlos nur für die Zeit nach');
  }, 60_000);

  it('cuts the activities when their time is over, and still gives a report that says so', async () => {
    let reads = 0;
    jump(170, (q) => isHeld('ev1') && q.path === SecurityActivityCollection && ++reads === 1);
    for (let i = 0; i < 600; i++) activity(`m${i}`, new Date(Date.parse('2026-12-12T00:00:00.000Z') + i).toISOString());
    const text = await readme({ eventKeys: ['ev1'] });
    expect(text).toContain('Die Zeit zum Lesen der Aktivitäten lief ab');
    expect(text).toMatch(/Konto `u1`: (lückenlos nur|nicht gelesen)/);
  });

  it('starts no upload after 240 s and says so with the code the page knows', async () => {
    fetchMock.mockImplementation(async () => { vi.setSystemTime(T0 + 241_000); return new Response('{}', { status: 200 }); });
    await expect(call({ eventKeys: ['ev1'] })).rejects.toMatchObject({ code: 'deadline-exceeded' });
    expect(bucket.save).not.toHaveBeenCalled();
    expect(historyOf(eventPath('ev1')).map((h) => h.kind)).toEqual(['legalHold']);
  });

  it('reads nothing for the report when the holds take too long', async () => {
    jump(100, (q) => q.path === SecurityActivityCollection);
    await expect(call({ eventKeys: ['ev1'] })).rejects.toMatchObject({ code: 'deadline-exceeded' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(bucket.save).not.toHaveBeenCalled();
  });

  it('gives the rest of the context when its time is over', async () => {
    jump(190, (q) => q.path === GroupCollection);
    const files = await open(await call({ eventKeys: ['ev1'] }));
    expect(JSON.parse(files['context.json'])).toMatchObject({ tenants: { error: 'deadline-exceeded' } });
    expect(files['README.md']).toContain('context.json, Mandanten: konnte nicht gelesen werden (Fehler deadline-exceeded)');
  });

  it('names a list of the context that was cut', async () => {
    for (let i = 0; i < 200; i++) db.seed(`${UserCollection}/more${i}`, { tenants: ['scs'], roles: { admin: true } });
    const files = await open(await call({ eventKeys: ['ev1'] }));
    expect((JSON.parse(files['context.json']) as { tenants: { admins: unknown[] }[] }).tenants[0].admins).toHaveLength(200);
    expect(files['README.md']).toContain('context.json, Administratoren des Mandanten `scs`: Es gibt mehr als 200, nur 200 sind enthalten');
  });

  it('names linked activities that no longer exist', async () => {
    event('ev1', { activityKeys: ['a1', 'gone'] });
    expect(await readme({ eventKeys: ['ev1'] })).toContain('Verknüpfte Aktivitäten, die es nicht mehr gibt: 1');
  });

  it('protects a linked activity of somebody else, and names who and when is in the report without protection', async () => {
    event('ev1', { activityKeys: ['a1', 'b1'] });
    activity('b2', '2026-12-12T10:00:00.000Z', { uid: 'u2', ip: '' });
    activity('b3', '2026-12-11T10:00:00.000Z', { uid: '', ip: '192.0.2.1' });
    const text = await readme({ eventKeys: ['ev1'] });
    expect(db.dump(`${SecurityActivityCollection}/b1`)?.['hold']).toBe(true);
    expect(text).toContain('- Konto `u2`: 1, von `2026-12-12T10:00:00.000Z` bis `2026-12-12T10:00:00.000Z`');
    expect(text).toContain('- Netzwerkadresse `192.0.2.1`: 1, von `2026-12-11T10:00:00.000Z`');
    expect(text).not.toContain('- Konto `u1`: 2, von');
  });

  it('warns about access links and says when the file is deleted', async () => {
    const text = await readme({ eventKeys: ['ev1'] });
    expect(text).toContain('Zugangslinks');
    expect(text).toContain('ein Jahr nach dem Erstellen gelöscht');
    expect(text).toContain('Alle Aktivitäten in diesem Bericht waren beim Lesen geschützt.');
  });

  it('reads the admin activity audit logs of the accounts, and all of them around an infrastructure event', async () => {
    const required = (): string[] => fetchMock.mock.calls.map(([, init]) => String((init as RequestInit | undefined)?.body ?? ''))
      .filter((b) => b.includes('_Required')).map((b) => (JSON.parse(b) as { filter: string }).filter);
    await call({ eventKeys: ['ev1'] });
    expect(required()).toEqual([expect.stringContaining('principalEmail="anna@x.ch"')]);
    fetchMock.mockClear();
    event('ev2', { type: 'infraChange', createdAt: '20261214100000', uid: '', ip: '', loginName: '', activityKeys: ['c1'] });
    activity('c1', '2026-12-14T08:00:00.000Z', { type: 'infraChange', uid: '', ip: '', loginName: 'dev@x.ch', details: { principal: 'sa@p1.iam.gserviceaccount.com' } });
    const files = await open(await call({ eventKeys: ['ev2'] }));
    expect(required()[0]).toContain('(timestamp>="2026-12-14T07:00:00.000Z" AND timestamp<="2026-12-14T10:00:00.000Z")');
    expect(required()[1]).toContain('principalEmail="sa@p1.iam.gserviceaccount.com"');
    expect(JSON.parse(files['platform-logs.json'])).toMatchObject({ adminActivity: { entries: [{ insertId: 'i1' }], searches: [{ name: 'incident', entries: 1 }, { name: 'account', entries: 0 }] } });
    expect(files['README.md']).toContain('- Änderungen an der Infrastruktur: 1');
  });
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
    expect(await verifyHistory('ev1')).toEqual({ ok: true });
  });

  it('a second report also holds what was recorded since the first hold', async () => {
    await call({ eventKeys: ['ev1'] });
    vi.setSystemTime(new Date('2026-12-14T11:00:00.000Z'));
    activity('a9', '2026-12-14T10:30:00.000Z');
    const files = await open(await call({ eventKeys: ['ev1'] }));
    expect(db.dump(`${SecurityActivityCollection}/a9`)?.['hold']).toBe(true);
    expect((JSON.parse(files['activity.json']) as { okey: string; hold: boolean }[]).find((r) => r.okey === 'a9')?.hold).toBe(true);
    expect(historyOf(eventPath('ev1')).map((h) => h.kind)).toEqual(['legalHold', 'reportExported', 'legalHold', 'reportExported']);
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

describe('exportSecurityReport: step-up (Plan F)', () => {
  const signedIn = (ageSeconds: number, eventKeys = ['ev1'], uid = OP): Promise<Result> =>
    (exportSecurityReport as unknown as { run: (r: unknown) => Promise<Result> }).run({
      data: { eventKeys }, app: { appId: 'x' }, rawRequest: { headers: {} },
      auth: { uid, token: { auth_time: Date.now() / 1000 - ageSeconds, firebase: { sign_in_provider: 'password' } } },
    });
  beforeEach(() => { db.seed('security-counters/stepUp', { enforce: true }); });

  it('asks before the legal hold is set, and leaves nothing behind', async () => {
    const activities = db.ids(SecurityActivityCollection);
    await expect(signedIn(3600)).rejects.toMatchObject({ code: 'failed-precondition', message: 'reauth-required' });
    expect(db.dump(eventPath('ev1'))?.['legalHold']).toBe(false);
    expect(historyOf(eventPath('ev1'))).toEqual([]);
    expect(db.ids(SecurityActivityCollection)).toEqual(activities);
    expect(bucket.save).not.toHaveBeenCalled();
  });

  it('makes the report after a fresh sign-in', async () => {
    expect((await signedIn(10)).downloadUrl).toBe('https://signed.example/x');
  });

  it('refuses a stranger and an unknown event before the question', async () => {
    await expect(signedIn(3600, ['ev1'], 'admin1')).rejects.toMatchObject({ code: 'permission-denied' });
    await expect(signedIn(3600, ['nope'])).rejects.toMatchObject({ code: 'not-found' });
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
