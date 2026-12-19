import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SecurityActivityCollection, UserCollection } from '@okr/shared-models';
import type { SecurityActivityModel } from '@okr/shared-models';
import { FakeFirestore } from './testing/firestore-fake';
import type { RaiseEventInput } from './events';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown, calls: 0 }));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => { dbRef.calls++; return dbRef.current; },
}));

const log = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('firebase-functions/v2', () => ({ logger: log }));

vi.mock('./geo', () => ({
  EMPTY_GEO: { country: '', asn: 0, asnOrg: '' },
  geoLookup: async () => ({ country: '', asn: 0, asnOrg: '' }),
}));

const raiseMock = vi.hoisted(() => ({ raise: vi.fn() }));
vi.mock('./raise-and-notify', () => ({ raiseAndNotify: (input: RaiseEventInput) => raiseMock.raise(input) }));

const write = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock('./wipe-check', () => ({ recordWrite: write.record }));

import { hash16 } from './counters';
import {
  adminKeysDiff, handleAccountingConfigWritten, handleAddressWritten, handleAppConfigWritten, handleBillWritten, handleGroupWritten,
  handleDocumentWritten, handleJournalWritten, handleMailJobCreated, handlePersonWritten, handleResponsibilityWritten, handleTripWritten,
  handleUserWritten, rolesDiff, writerOf, zurichHourOf,
} from './audit-triggers';
import { massMailingIdOf } from './mailing-check';
import { markRoleWriter } from './role-writer';
import { ibanHashOf } from './payment-check';
import type { AuditCreatedEvent, AuditWrittenEvent } from './audit-triggers';

const NOW = new Date('2026-12-14T10:15:00.000Z'); // 11:15 Zurich
const NIGHT = new Date('2026-12-14T22:30:00.000Z'); // 23:30 Zurich (CET)
let db: FakeFirestore;

const snap = (data?: Record<string, unknown>) => ({ exists: data !== undefined, data: () => data });
const ev = (
  params: Record<string, string>, before: Record<string, unknown> | undefined, after: Record<string, unknown> | undefined,
  authType = 'app_user', authId: string | undefined = 'admin1', id?: string,
): AuditWrittenEvent => ({ params, data: { before: snap(before), after: snap(after) }, authType, authId, id } as unknown as AuditWrittenEvent);

const raised = (): RaiseEventInput[] => raiseMock.raise.mock.calls.map((c) => c[0] as RaiseEventInput);
const activities = (): SecurityActivityModel[] =>
  db.ids(SecurityActivityCollection).map((id) => db.dump(`${SecurityActivityCollection}/${id}`) as unknown as SecurityActivityModel);

beforeEach(() => {
  db = new FakeFirestore();
  dbRef.current = db;
  dbRef.calls = 0;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  raiseMock.raise.mockReset().mockResolvedValue(undefined);
  log.warn.mockReset();
  write.record.mockReset().mockResolvedValue(undefined);
  db.seed(`${UserCollection}/admin1`, { tenants: ['scs'], personKey: 'pa', roles: { admin: true } });
  db.seed(`${UserCollection}/u2`, { tenants: ['scs'], personKey: 'p2', roles: { registered: true } });
});

describe('pure helpers', () => {
  it('rolesDiff gives added and removed true roles', () => {
    expect(rolesDiff(undefined, { admin: true })).toEqual({ added: ['admin'], removed: [] });
    expect(rolesDiff({ admin: true, privileged: true }, undefined)).toEqual({ added: [], removed: ['admin', 'privileged'] });
    expect(rolesDiff({ admin: true, registered: true }, { registered: true, admin: true })).toEqual({ added: [], removed: [] });
    expect(rolesDiff({ admin: true }, { admin: false })).toEqual({ added: [], removed: ['admin'] });
  });

  it('adminKeysDiff compares the admin keys', () => {
    expect(adminKeysDiff([{ key: 'a' }], [{ key: 'a' }, { key: 'b' }, { key: '' }])).toEqual({ added: ['b'], removed: [] });
    expect(adminKeysDiff([{ key: 'a' }], undefined)).toEqual({ added: [], removed: ['a'] });
  });

  it('writerOf: a candidate user unless the type is a non-user one or the id an email (hashed)', () => {
    expect(writerOf('app_user', 'u1')).toEqual({ writer: 'u1', isUser: true });
    expect(writerOf('unknown', 'u1')).toEqual({ writer: 'u1', isUser: true });
    expect(writerOf('unknown', 'x@gmail.com')).toEqual({ writer: `unknown:${hash16('x@gmail.com')}`, isUser: false });
    expect(writerOf('user', 'u1')).toEqual({ writer: 'u1', isUser: true });
    expect(writerOf('api_key', 'u1')).toEqual({ writer: 'u1', isUser: true });
    expect(writerOf('user', 'x@example.ch')).toEqual({ writer: `user:${hash16('x@example.ch')}`, isUser: false });
    expect(writerOf('api_key', undefined)).toEqual({ writer: 'api_key', isUser: false });
    expect(writerOf('service_account', 'sa@x')).toEqual({ writer: `service_account:${hash16('sa@x')}`, isUser: false });
    expect(writerOf('system', undefined)).toEqual({ writer: 'system', isUser: false });
  });

  it('zurichHourOf follows CET and CEST', () => {
    expect(zurichHourOf(NIGHT)).toBe(23);
    expect(zurichHourOf(new Date('2026-07-01T04:00:00.000Z'))).toBe(6);
  });
});

describe('securityUserWritten: a change through setUserRoles', () => {
  type RoleFlags = Record<string, boolean>;
  const SERVICE = `service_account:${hash16('sa@x')}`;
  const markerIds = () => db.ids('security-counters').filter((id) => id.startsWith('roleWriter_'));
  /** Writes the roles as a service account does, with the note of `by` in the same commit; the result delivers the event. */
  const save = async (by: string | undefined, before: RoleFlags, after: RoleFlags, uid = 'u2', id?: string) => {
    const ref = db.doc(`${UserCollection}/${uid}`);
    await db.runTransaction(async (tx) => {
      if (by) markRoleWriter(tx as never, uid, after, by);
      tx.update(ref, { roles: after });
    });
    const event = ev({ uid }, { tenants: ['scs'], roles: before }, { tenants: ['scs'], roles: after }, 'service_account', 'sa@x', id);
    Object.assign(event.data?.after ?? {}, { updateTime: (await ref.get()).updateTime });
    return () => handleUserWritten(event);
  };
  const writers = () => raised().map((e) => (e.fields.details as Record<string, string>)['by']);

  beforeEach(() => db.seed(`${UserCollection}/admin2`, { tenants: ['scs'], personKey: 'pb', roles: { admin: true } }));

  it('is judged with the admin as writer, once, and leaves the note to expire', async () => {
    vi.setSystemTime(NIGHT);
    const deliver = await save('admin1', { registered: true }, { registered: true, privileged: true });
    await deliver();
    expect(raised()).toHaveLength(1);
    expect(raised()[0]).toMatchObject({ rules: ['roleGrantPriv', 'roleOffHours'], score: 83 });
    expect(raised()[0].fields.details).toMatchObject({ by: 'admin1', authType: 'service_account' });
    expect(activities()).toHaveLength(1);
    expect(activities()[0].details).toMatchObject({ by: 'admin1' });
    expect(markerIds()).toHaveLength(1);
  });

  it('sees an admin who raises the own roles', async () => {
    await (await save('admin1', { admin: true }, { admin: true, treasurer: true }, 'admin1'))();
    expect(raised()[0].rules).toContain('roleSelf');
  });

  it('without a note the writer stays the service account', async () => {
    await (await save(undefined, {}, { privileged: true }))();
    expect(raised()[0].score).toBe(0);
    expect(writers()).toEqual([SERVICE]);
  });

  it('the same change by a console or a script afterwards does not name the admin', async () => {
    await (await save('admin1', {}, { privileged: true }))();
    await (await save(undefined, { privileged: true }, {}))();
    await (await save(undefined, {}, { privileged: true }))();
    expect(writers()).toEqual(['admin1', SERVICE, SERVICE]);
  });

  it('two admins who make the same change are each named for their own', async () => {
    const first = await save('admin1', {}, { privileged: true });
    await save(undefined, { privileged: true }, {});
    const second = await save('admin2', {}, { privileged: true });
    await first();
    await second();
    expect(writers()).toEqual(['admin1', 'admin2']);
  });

  it('a grant, its removal and the same grant again keep their writers, in reverse order too', async () => {
    const events = [
      await save('admin1', {}, { privileged: true }, 'u2', 'e1'),
      await save('admin2', { privileged: true }, {}, 'u2', 'e2'),
      await save('admin1', {}, { privileged: true }, 'u2', 'e3'),
    ];
    for (const deliver of [...events].reverse()) await deliver();
    expect(writers()).toEqual(['admin1', 'admin2', 'admin1']);
    expect(markerIds()).toHaveLength(3);
  });

  it('the note of another user does not count', async () => {
    await save('admin1', {}, { privileged: true }, 'admin2');
    await (await save(undefined, {}, { privileged: true }))();
    expect(writers()).toEqual([SERVICE]);
  });

  it('a note does not count for a write by a user', async () => {
    await save('admin1', {}, { privileged: true });
    await handleUserWritten(ev({ uid: 'u2' }, { tenants: ['scs'], roles: {} }, { tenants: ['scs'], roles: { privileged: true } }, 'app_user', 'u9'));
    expect(writers()).toEqual(['u9']);
    expect(markerIds()).toHaveLength(1);
  });

  it('a late event still finds its note after 23 hours, not after 24', async () => {
    const [late, tooLate] = [
      await save('admin1', {}, { privileged: true }, 'u2', 'e1'), await save('admin1', { privileged: true }, { treasurer: true }, 'u2', 'e2'),
    ];
    vi.setSystemTime(new Date(NOW.getTime() + 23 * 3_600_000));
    await late();
    vi.setSystemTime(new Date(NOW.getTime() + 24 * 3_600_000));
    await tooLate();
    expect(writers()).toEqual(['admin1', SERVICE]);
  });

  it('a deleted account has no update time and names the service account', async () => {
    await save('admin1', {}, { privileged: true });
    await handleUserWritten(ev({ uid: 'u2' }, { tenants: ['scs'], roles: { privileged: true } }, undefined, 'service_account', 'sa@x'));
    expect(writers()).toEqual([SERVICE]);
  });

  it('a failed read of the notes records the change with the service account', async () => {
    const deliver = await save('admin1', {}, { privileged: true });
    const real = db.collection.bind(db);
    vi.spyOn(db, 'collection').mockImplementation((name) => {
      const c = real(name);
      if (name === 'security-counters') c.where = () => { throw new Error('down'); };
      return c;
    });
    await expect(deliver()).resolves.toBeUndefined();
    expect(writers()).toEqual([SERVICE]);
    expect(activities()).toHaveLength(1);
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('roleWriterOf: not read'));
  });
});

describe('securityUserWritten', () => {
  it('a service_account adding admin raises info with score 0', async () => {
    await handleUserWritten(ev({ uid: 'u2' }, { tenants: ['scs'], roles: {} }, { tenants: ['scs'], roles: { admin: true } },
      'service_account', 'sa@x'));
    expect(raised()).toHaveLength(1);
    const e = raised()[0];
    expect(e).toMatchObject({ type: 'roleChanged', subject: 'u2', score: 0, rules: [] });
    expect(e.fields.details).toMatchObject({
      added: 'admin', removed: '', by: `service_account:${hash16('sa@x')}`, target: 'u2', after: 'admin', authType: 'service_account',
    });
    expect(activities()[0]).toMatchObject({ type: 'roleChange', uid: 'u2', tenants: ['scs'] });
  });

  it('a write that changes only lastLogin reads nothing and records nothing', async () => {
    const roles = { registered: true };
    await handleUserWritten(ev({ uid: 'u2' }, { roles, lastLogin: 'a' }, { roles: { registered: true }, lastLogin: 'b' }));
    expect(dbRef.calls).toBe(0);
    expect(activities()).toHaveLength(0);
    expect(raised()).toHaveLength(0);
  });

  it('an admin granting privileged at 23:30 Zurich scores (40 + 15) × 1.5 = 83', async () => {
    vi.setSystemTime(NIGHT);
    await handleUserWritten(ev({ uid: 'u2' }, { tenants: ['scs'], roles: { registered: true } },
      { tenants: ['scs'], roles: { registered: true, privileged: true } }));
    const e = raised()[0];
    expect(e.rules).toEqual(['roleGrantPriv', 'roleOffHours']);
    expect(e.score).toBe(83);
    expect(e.fields.details).toMatchObject({ before: 'registered', after: 'privileged,registered', by: 'admin1' });
  });

  it("an 'unknown' writer with a users doc is judged as a user", async () => {
    await handleUserWritten(ev({ uid: 'u2' }, { roles: {} }, { roles: { privileged: true } }, 'unknown', 'admin1'));
    expect(raised()[0]).toMatchObject({ rules: ['roleGrantPriv'], score: 60 });
    expect(raised()[0].fields.details).toMatchObject({ by: 'admin1', authType: 'unknown' });
  });

  it.each(['api_key', 'user'])('self-granted admin rights do not pass as harmless when the write carries %s', async (authType) => {
    await handleUserWritten(ev({ uid: 'u2' }, { tenants: ['scs'], roles: {} }, { tenants: ['scs'], roles: { admin: true } }, authType, 'u2'));
    expect(raised()[0].rules).toEqual(['roleGrantPriv', 'roleSelf']);
    expect(raised()[0].score).toBeGreaterThan(0);
  });

  it('a candidate user without a users doc is still scored, and flagged', async () => {
    await handleUserWritten(ev({ uid: 'u2' }, { roles: {} }, { roles: { admin: true } }, 'unknown', 'ghost'));
    expect(raised()[0]).toMatchObject({ rules: ['roleGrantPriv'], score: 40 });
    expect(raised()[0].fields.details).toMatchObject({ by: 'ghost', writerNoUserDoc: 'true' });
    expect(activities()[0].details).not.toHaveProperty('writerNoUserDoc');
  });

  it("a service account creating an account with only 'registered' records but raises nothing", async () => {
    await handleUserWritten(ev({ uid: 'u3' }, undefined, { tenants: ['scs'], roles: { registered: true } }, 'service_account', 'sa@x'));
    expect(activities()).toHaveLength(1);
    expect(raised()).toHaveLength(0);
  });

  it('a deleted user doc gives all its roles as removed', async () => {
    await handleUserWritten(ev({ uid: 'u2' }, { tenants: ['scs'], roles: { registered: true, admin: true } }, undefined));
    expect(raised()[0].fields.details).toMatchObject({ removed: 'admin,registered', added: '', after: '' });
  });

  it('a repeated delivery of one CloudEvent records and raises once', async () => {
    const e = ev({ uid: 'u2' }, { roles: {} }, { roles: { admin: true } }, 'app_user', 'admin1', 'evt-1');
    await handleUserWritten(e);
    await handleUserWritten(e);
    expect(activities()).toHaveLength(1);
    expect(raised()).toHaveLength(1);
  });

  it('a user changing their own roles fires roleSelf', async () => {
    await handleUserWritten(ev({ uid: 'u2' }, { roles: {} }, { roles: { registered: true } }, 'app_user', 'u2'));
    expect(raised()[0].rules).toEqual(['roleSelf']);
  });
});

describe('securityGroupWritten', () => {
  it('an added admin raises groupAdminChanged on the group', async () => {
    await handleGroupWritten(ev({ groupId: 'g1' }, { tenants: ['scs'], admins: [] }, { tenants: ['scs'], admins: [{ key: 'p2' }] }));
    expect(raised()[0]).toMatchObject({ type: 'groupAdminChanged', subject: 'g1', rules: [], score: 0 });
    expect(raised()[0].fields.details).toMatchObject({ added: 'p2', target: 'g1', by: 'admin1' });
  });

  it('a group write without an admin change reads nothing', async () => {
    await handleGroupWritten(ev({ groupId: 'g1' }, { name: 'a', admins: [{ key: 'p2' }] }, { name: 'b', admins: [{ key: 'p2' }] }));
    expect(dbRef.calls).toBe(0);
  });
});

describe('securityResponsibilityWritten', () => {
  const resp = (key?: string) => ({ tenants: ['scs'], name: 'payment_approver', ...(key ? { responsibleAvatar: { key } } : {}) });

  it('a new payment approver is a paymentApprover role change (P1)', async () => {
    await handleResponsibilityWritten(ev({ id: 'r1' }, resp('p2'), resp('p3')));
    const e = raised()[0];
    expect(e).toMatchObject({ type: 'roleChanged', subject: 'r1', rules: ['roleGrantPriv'], score: 60 });
    expect(e.fields.details).toMatchObject({ added: 'paymentApprover', removed: 'paymentApprover', target: 'p3', before: 'p2', after: 'p3' });
  });

  it('assigning yourself fires roleSelf', async () => {
    await handleResponsibilityWritten(ev({ id: 'r1' }, resp(), resp('pa')));
    expect(raised()[0].rules).toEqual(['roleGrantPriv', 'roleSelf']);
  });

  it('another responsibility or an unchanged key reads nothing', async () => {
    await handleResponsibilityWritten(ev({ id: 'r2' }, { name: 'treasurer', responsibleAvatar: { key: 'a' } }, { name: 'treasurer', responsibleAvatar: { key: 'b' } }));
    await handleResponsibilityWritten(ev({ id: 'r1' }, resp('p2'), { ...resp('p2'), notes: 'x' }));
    expect(dbRef.calls).toBe(0);
  });
});

describe('securityAppConfigWritten', () => {
  it('a changed allowedCountries raises adminAction with securityConfig (90)', async () => {
    await handleAppConfigWritten(ev({ id: 'scs' },
      { security: { allowedCountries: ['CH'], alertSeverity: 'medium' } },
      { security: { alertSeverity: 'medium', allowedCountries: ['CH', 'US'] } }));
    const e = raised()[0];
    expect(e).toMatchObject({ type: 'adminAction', subject: 'admin1', rules: ['securityConfig'], score: 90, tenants: ['scs'] });
    expect(e.fields.details).toMatchObject({
      action: 'securityConfig',
      authType: 'app_user',
      before: '{"alertSeverity":"medium","allowedCountries":["CH"]}',
      after: '{"alertSeverity":"medium","allowedCountries":["CH","US"]}',
    });
  });

  it('a redelivered app-config event records and raises once', async () => {
    const e = ev({ id: 'scs' }, { security: { alertSeverity: 'high' } }, { security: { alertSeverity: 'low' } }, 'app_user', 'admin1', 'evt-9');
    await handleAppConfigWritten(e);
    await handleAppConfigWritten(e);
    expect(activities().filter((a) => a.type === 'adminAction')).toHaveLength(1);
    expect(raised()).toHaveLength(1);
  });

  it('logs only allowedCountries and alertSeverity', async () => {
    await handleAppConfigWritten(ev({ id: 'scs' }, { security: { alertSeverity: 'high', other: 'x' } }, { security: { alertSeverity: 'low', other: 'y' } }));
    expect(raised()[0].fields.details).toMatchObject({
      before: '{"alertSeverity":"high","allowedCountries":null}', after: '{"alertSeverity":"low","allowedCountries":null}',
    });
  });

  it('switching blockForeignSignIn on and off is logged', async () => {
    const on = { security: { alertSeverity: 'high', blockForeignSignIn: true } };
    const absent = { security: { alertSeverity: 'high' } };
    await handleAppConfigWritten(ev({ id: 'scs' }, absent, on));
    await handleAppConfigWritten(ev({ id: 'scs' }, on, absent, 'app_user', 'admin1', 'evt-off'));
    await handleAppConfigWritten(ev({ id: 'scs' }, on, { security: { ...on.security, blockForeignSignIn: false } }, 'app_user', 'admin1', 'evt-false'));
    const without = '{"alertSeverity":"high","allowedCountries":null}';
    const withOn = '{"alertSeverity":"high","allowedCountries":null,"blockForeignSignIn":true}';
    expect(raised().map((r) => [r.fields.details?.['before'], r.fields.details?.['after']])).toEqual([
      [without, withOn], [withOn, without], [withOn, withOn.replace('true', 'false')],
    ]);
  });

  it('an unchanged security (keys reordered) with another field changed raises nothing', async () => {
    await handleAppConfigWritten(ev({ id: 'scs' },
      { name: 'a', security: { allowedCountries: ['CH'], alertSeverity: 'high' } },
      { name: 'b', security: { alertSeverity: 'high', allowedCountries: ['CH'] } }));
    expect(dbRef.calls).toBe(0);
    expect(raised()).toHaveLength(0);
  });
});

describe('securityAddressWritten / securityBillWritten (IBAN changes)', () => {
  const RAW = 'CH93 0076 2011 6238 5295 7';
  const bank = (iban: string) => ({ tenants: ['scs'], addressChannel: 'bankaccount', iban, parentKey: 'person.p2' });

  it('a changed IBAN records a bankDetailChange with the hash only, and no event', async () => {
    await handleAddressWritten(ev({ id: 'a1' }, bank('CH5604835012345678009'), bank(RAW), 'app_user', 'admin1', 'e1'));
    expect(raised()).toHaveLength(0);
    const [a] = activities();
    expect(a).toMatchObject({ type: 'bankDetailChange', uid: 'admin1', tenants: ['scs'], target: 'addresses/a1' });
    expect(a.details).toMatchObject({ ibanHash: ibanHashOf(RAW), collection: 'addresses', authType: 'app_user' });
    const stored = JSON.stringify(a);
    for (const raw of [RAW, 'CH9300762011623852957', 'CH5604835012345678009', '0076', '5295']) expect(stored).not.toContain(raw);
  });

  it.each(['api_key', 'user'])('keeps the uid of an end user written as %s, for the payment check', async (authType) => {
    await handleAddressWritten(ev({ id: 'a1' }, bank('CH5604835012345678009'), bank(RAW), authType, 'admin1'));
    expect(activities()[0]).toMatchObject({ type: 'bankDetailChange', uid: 'admin1' });
  });

  it('only reformatting the IBAN (spaces, case) records nothing', async () => {
    await handleAddressWritten(ev({ id: 'a1' }, bank('ch9300762011623852957'), bank(RAW)));
    expect(activities()).toHaveLength(0);
  });

  it('an address of another channel returns before any read', async () => {
    await handleAddressWritten(ev({ id: 'a1' }, { addressChannel: 'email', email: 'a@b.ch' }, { addressChannel: 'email', email: 'c@d.ch' }));
    expect(dbRef.calls).toBe(0);
    expect(activities()).toHaveLength(0);
  });

  it('a non-user writer is recorded without a uid', async () => {
    await handleAddressWritten(ev({ id: 'a1' }, undefined, bank(RAW), 'service_account', 'sa@x'));
    expect(activities()[0]).toMatchObject({ uid: '' });
    expect(activities()[0].details).toMatchObject({ by: `service_account:${hash16('sa@x')}` });
  });

  it('a removed IBAN records nothing', async () => {
    await handleAddressWritten(ev({ id: 'a1' }, bank(RAW), undefined));
    expect(dbRef.calls).toBe(0);
  });

  it('a bill created with its IBAN, or a write that keeps the IBAN, reads nothing', async () => {
    await handleBillWritten(ev({ id: 'b1' }, undefined, { tenants: ['scs'], creditorIban: RAW }));
    await handleBillWritten(ev({ id: 'b1' }, { tenants: ['scs'], creditorIban: RAW, status: 'a' }, { tenants: ['scs'], creditorIban: RAW, status: 'b' }));
    expect(dbRef.calls).toBe(0);
    expect(activities()).toHaveLength(0);
  });

  it('a replaced creditorIban records a bankDetailChange with the hash only', async () => {
    await handleBillWritten(ev({ id: 'b1' }, { tenants: ['scs'], creditorIban: 'CH5604835012345678009' }, { tenants: ['scs'], creditorIban: RAW }));
    const [a] = activities();
    expect(a).toMatchObject({ type: 'bankDetailChange', target: 'bills/b1' });
    expect(a.details).toMatchObject({ ibanHash: ibanHashOf(RAW), collection: 'bills' });
    expect(JSON.stringify(a)).not.toContain('CH93');
    expect(raised()).toHaveLength(0);
  });

  it('clearing the IBAN of a bill and then setting a new one records the new one', async () => {
    await handleBillWritten(ev({ id: 'b1' }, { tenants: ['scs'], creditorIban: 'CH5604835012345678009' }, { tenants: ['scs'], creditorIban: '' }, 'app_user', 'admin1', 'e1'));
    expect(activities()).toHaveLength(0);
    await handleBillWritten(ev({ id: 'b1' }, { tenants: ['scs'], creditorIban: '' }, { tenants: ['scs'], creditorIban: RAW }, 'app_user', 'admin1', 'e2'));
    expect(activities()).toHaveLength(1);
    expect(activities()[0].details).toMatchObject({ ibanHash: ibanHashOf(RAW) });
  });
});

describe('counting the writes of the high-value collections', () => {
  it.each([
    ['persons', handlePersonWritten], ['docs', handleDocumentWritten], ['bookings', handleJournalWritten], ['trips', handleTripWritten],
    ['addresses', handleAddressWritten], ['bills', handleBillWritten],
  ])('%s: hands every write over with its writer and the time of the write', async (collection, handle) => {
    const e = { ...ev({ id: 'x1' }, { name: 'a' }, undefined, 'service_account', 'sa@x'), time: '2026-12-14T09:59:58.000Z' } as AuditWrittenEvent;
    await handle(e);
    expect(write.record).toHaveBeenCalledExactlyOnceWith({
      collection, docId: 'x1', before: { name: 'a' }, after: undefined, authType: 'service_account', authId: 'sa@x',
      at: new Date('2026-12-14T09:59:58.000Z'),
    });
    expect(activities()).toHaveLength(0);
  });

  const bill = (creditorIban: string) => ({ tenants: ['scs'], creditorIban });
  const change = () => ev({ id: 'b1' }, bill('CH5604835012345678009'), bill('CH9300762011623852957'));

  it('a failing count does not stop the IBAN check', async () => {
    write.record.mockRejectedValue(new Error('boom'));
    await expect(handleBillWritten(change())).resolves.toBeUndefined();
    expect(activities()).toHaveLength(1);
  });

  it('a count that hangs does not hold the IBAN check back', async () => {
    write.record.mockReturnValue(new Promise(() => undefined));
    void handleBillWritten(change());
    await vi.waitFor(() => expect(activities()).toHaveLength(1));
  });

  it('a failing IBAN check does not stop the count', async () => {
    dbRef.current = undefined;
    await expect(handleBillWritten(change())).resolves.toBeUndefined();
    expect(write.record).toHaveBeenCalledTimes(1);
  });
});

describe('securityAccountingConfigWritten (F3)', () => {
  it('a backend change from bexio to okr raises paymentFraud with accountingBackend (60)', async () => {
    await handleAccountingConfigWritten(ev({ id: 'gss' }, { tenants: ['scs'], accountingBackend: 'bexio' },
      { tenants: ['scs'], accountingBackend: 'okr' }));
    expect(raised()).toHaveLength(1);
    const e = raised()[0];
    expect(e).toMatchObject({ type: 'paymentFraud', subject: 'admin1', rules: ['accountingBackend'], score: 60, tenants: ['scs'] });
    expect(e.fields.details).toMatchObject({ books: 'gss', before: 'bexio', after: 'okr', by: 'admin1', authType: 'app_user' });
    expect(activities()[0]).toMatchObject({ type: 'accountingBackendChange', target: 'accounting-configs/gss' });
  });

  it('another config field changed reads nothing', async () => {
    await handleAccountingConfigWritten(ev({ id: 'gss' }, { accountingBackend: 'bexio', reminderFee: 1 }, { accountingBackend: 'bexio', reminderFee: 2 }));
    expect(dbRef.calls).toBe(0);
    expect(raised()).toHaveLength(0);
  });

  it('a redelivered event records and raises once', async () => {
    const e = ev({ id: 'gss' }, { accountingBackend: 'native' }, { accountingBackend: 'bexio' }, 'app_user', 'admin1', 'evt-1');
    await handleAccountingConfigWritten(e);
    await handleAccountingConfigWritten(e);
    expect(raised()).toHaveLength(1);
    expect(activities()).toHaveLength(1);
  });
});

describe('securityMailJobCreated (M1–M2)', () => {
  const addrs = (n: number, from = 0): string[] => Array.from({ length: n }, (_, k) => `m${k + from}@x.ch`);
  const job = (bcc: string[], over: Record<string, unknown> = {}) => ({ tenants: ['scs'], to: ['club@x.ch'], cc: [], bcc, subject: 'S', body: 'B', ...over });
  const created = (data: Record<string, unknown> | undefined, authType = 'app_user', authId: string | undefined = 'admin1', id = 'j1') =>
    ({ params: { id }, data: data ? snap(data) : undefined, authType, authId, id: 'e1' } as unknown as AuditCreatedEvent);

  it('a mail job written by a service account records nothing', async () => {
    await handleMailJobCreated(created(job(addrs(80)), 'service_account', 'sa@x'));
    expect(activities()).toHaveLength(0);
    expect(raised()).toHaveLength(0);
  });

  it('a user job to 60 unique addresses records a massMailing without any address, subject or body', async () => {
    await handleMailJobCreated(created(job([...addrs(59), 'M0@x.ch', ' m1@x.ch'])));
    const [a] = activities();
    expect(db.ids(SecurityActivityCollection)).toEqual([massMailingIdOf('mailJob', 'j1')]);
    expect(a).toMatchObject({ type: 'massMailing', uid: 'admin1', tenants: ['scs'], functionName: 'securityMailJobCreated' });
    expect(a.details).toEqual({ channel: 'mailJob', count: '60', windowCount: '60', key: 'j1', authType: 'app_user' });
    expect(JSON.stringify(a)).not.toContain('@x.ch');
    expect(raised()[0]).toMatchObject({ type: 'massMailing', rules: ['firstMassMailing'] });
  });

  it("an end user arriving as authType 'unknown' is still judged", async () => {
    await handleMailJobCreated(created(job(addrs(60)), 'unknown'));
    expect(activities()).toHaveLength(1);
  });

  it('49 recipients record nothing; a redelivery records once', async () => {
    await handleMailJobCreated(created(job(addrs(48))));
    expect(activities()).toHaveLength(0);
    await handleMailJobCreated(created(job(addrs(60))));
    await handleMailJobCreated(created(job(addrs(60))));
    expect(activities()).toHaveLength(1);
    expect(raised()).toHaveLength(1);
  });

  it('a missing snapshot never throws', async () => {
    await expect(handleMailJobCreated(created(undefined))).resolves.toBeUndefined();
  });
});

describe('missing before or after', () => {
  it('no trigger throws on a create, a delete or an empty change', async () => {
    const empty = { params: { uid: 'u2', groupId: 'g1', id: 'scs' }, authType: 'app_user', authId: 'admin1' } as unknown as AuditWrittenEvent;
    for (const handle of [
      handleUserWritten, handleGroupWritten, handleResponsibilityWritten, handleAppConfigWritten, handleAddressWritten, handleBillWritten,
      handleAccountingConfigWritten,
    ]) {
      await expect(handle(empty)).resolves.toBeUndefined();
    }
    await expect(handleUserWritten(ev({ uid: 'u2' }, undefined, { roles: { admin: true } }))).resolves.toBeUndefined();
    await expect(handleUserWritten(ev({ uid: 'u2' }, { roles: { admin: true } }, undefined))).resolves.toBeUndefined();
    await expect(handleGroupWritten(ev({ groupId: 'g1' }, { admins: [{ key: 'a' }] }, undefined))).resolves.toBeUndefined();
    await expect(handleResponsibilityWritten(ev({ id: 'r1' }, undefined, { name: 'payment_approver', responsibleAvatar: { key: 'p2' } })))
      .resolves.toBeUndefined();
    await expect(handleAppConfigWritten(ev({ id: 'scs' }, undefined, { security: { alertSeverity: 'high' } }))).resolves.toBeUndefined();
    await expect(handleAppConfigWritten(ev({ id: 'scs' }, { security: { alertSeverity: 'high' } }, undefined))).resolves.toBeUndefined();
    expect(raised().map((e) => e.type)).toEqual(['roleChanged', 'roleChanged', 'groupAdminChanged', 'roleChanged', 'adminAction', 'adminAction']);
  });
});
