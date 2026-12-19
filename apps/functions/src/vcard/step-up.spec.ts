// Exporting more than one contact needs a fresh sign-in (spec 1.228, Plan F).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeFirestore } from '../security/testing/firestore-fake';

const state = vi.hoisted(() => ({ db: undefined as unknown, denials: [] as unknown[], exports: [] as Record<string, unknown>[] }));
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => state.db, FieldValue: { serverTimestamp: () => 'now' } }));
vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('../security/denials', () => ({ recordDenial: async (d: unknown) => { state.denials.push(d); } }));
vi.mock('../security/server-export', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../security/server-export')>()),
  recordServerExport: async (e: Record<string, unknown>) => { state.exports.push(e); },
}));

import { resetStepUpCache } from '../_shared/step-up';
import { vcardExport } from './index';

interface Result { filename: string; vcardBase64: string; recordCount: number }
const run = (targetIds: unknown[], ageSeconds: number, uid = 'admin1'): Promise<Result> =>
  (vcardExport as unknown as { run: (r: unknown) => Promise<Result> }).run({
    auth: { uid, token: { auth_time: Date.now() / 1000 - ageSeconds, firebase: { sign_in_provider: 'password' } } },
    app: { appId: 'a' }, data: { tenantId: 'scs', targetKind: 'person', targetIds }, rawRequest: { headers: {}, ip: '203.0.113.5' },
  });
const STALE = 3600;
const reauth = { code: 'failed-precondition', message: 'reauth-required' };
const cards = (r: Result): number => Buffer.from(r.vcardBase64, 'base64').toString('utf8').split('BEGIN:VCARD').length - 1;
let db: FakeFirestore;

beforeEach(() => {
  resetStepUpCache();
  state.denials = [];
  state.exports = [];
  db = new FakeFirestore();
  state.db = db;
  db.seed('security-counters/stepUp', { enforce: true });
  db.seed('users/admin1', { tenants: ['scs'], roles: { admin: true } });
  db.seed('users/member1', { tenants: ['scs'], roles: { registered: true } });
  db.seed('persons/p1', { tenants: ['scs'], firstName: 'Anna', lastName: 'Muster' });
  db.seed('persons/p2', { tenants: ['scs'], firstName: 'Beat', lastName: 'Muster' });
  db.seed('persons/foreign', { tenants: ['kwa'], firstName: 'Carla', lastName: 'Fremd' });
  db.seed('persons/old', { tenants: ['scs'], firstName: 'Dora', lastName: 'Alt', isArchived: true });
});

describe('vcardExport with a stale sign-in', () => {
  it('delivers one contact', async () => {
    expect(await run(['p1'], STALE)).toMatchObject({ recordCount: 1, filename: 'anna-muster.vcf' });
    expect(state.exports).toHaveLength(1);
  });

  it('refuses two contacts and records neither an export nor a denial', async () => {
    await expect(run(['p1', 'p2'], STALE)).rejects.toMatchObject(reauth);
    expect(db.ids('activities')).toEqual([]);
    expect(state.exports).toEqual([]);
    expect(state.denials).toEqual([]);
  });

  it('counts and delivers a contact named twice once', async () => {
    const r = await run(['p1', 'p1', '/p1', 'p1/'], STALE);
    expect(r.recordCount).toBe(1);
    expect(cards(r)).toBe(1);
  });

  it('does not count contacts that are not exported', async () => {
    expect((await run(['p1', 'nope', 'foreign', 'old'], STALE)).recordCount).toBe(1);
  });

  it('names the file after the one contact that is exported, however many were asked for', async () => {
    expect((await run(['p1', 'p1', 'nope'], STALE)).filename).toBe('anna-muster.vcf');
  });

  it('logs the contacts really exported and how many were asked for, never what the client sent', async () => {
    await run(['p1', 'p1/', 'nope', 'foreign', { text: 'x' }], STALE);
    const [id] = db.ids('activities');
    const payload = JSON.parse(String(db.dump(`activities/${id}`)?.['payload'])) as Record<string, unknown>;
    expect(payload).toMatchObject({ targetIds: ['p1'], requestedCount: 5, recordCount: 1 });
  });

  it('counts two contacts hidden between duplicates', async () => {
    await expect(run(['p1', 'p1', 'nope', 'p2'], STALE)).rejects.toMatchObject(reauth);
  });

  it('a member who may export one contact gets permission-denied for two, not the question', async () => {
    await expect(run(['p1', 'p2'], STALE, 'member1')).rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('stays not-found when nothing can be exported', async () => {
    await expect(run(['nope', 'foreign'], STALE)).rejects.toMatchObject({ code: 'not-found' });
  });
});

it('vcardExport delivers two contacts after a fresh sign-in, in the order asked for', async () => {
  const r = await run(['p2', 'p1'], 10);
  expect(cards(r)).toBe(2);
  const text = Buffer.from(r.vcardBase64, 'base64').toString('utf8');
  expect(text.indexOf('Beat')).toBeLessThan(text.indexOf('Anna'));
  expect(state.exports).toMatchObject([{ rows: 2 }]);
});
