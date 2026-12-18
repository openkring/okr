import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppConfigCollection, SecurityActivityCollection, UserCollection } from '@okr/shared-models';
import type { SecurityActivityModel } from '@okr/shared-models';
import { FakeFirestore } from './testing/firestore-fake';
import type { RaiseEventInput } from './events';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => dbRef.current,
}));

const log = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('firebase-functions/v2', () => ({ logger: log }));

vi.mock('./geo', () => ({
  EMPTY_GEO: { country: '', asn: 0, asnOrg: '' },
  clientIpOf: () => '203.0.113.5',
  geoLookup: async () => ({ country: 'CH', asn: 3303, asnOrg: 'Swisscom' }),
}));

const raiseMock = vi.hoisted(() => ({ raise: vi.fn() }));
vi.mock('./raise-and-notify', () => ({ raiseAndNotify: (input: RaiseEventInput) => raiseMock.raise(input) }));

import { recordAdminAction } from './admin-action';
import type { AdminActionInput } from './admin-action';

const NOW = new Date('2026-12-14T10:15:00.000Z');
let db: FakeFirestore;

const activities = (): SecurityActivityModel[] =>
  db.ids(SecurityActivityCollection).map((id) => db.dump(`${SecurityActivityCollection}/${id}`) as unknown as SecurityActivityModel);
const current = (type: string): SecurityActivityModel[] => activities().filter((a) => a.type === type && a.at === NOW.toISOString());
const raised = (): RaiseEventInput[] => raiseMock.raise.mock.calls.map((c) => c[0] as RaiseEventInput);

const input = (over: Partial<AdminActionInput>): AdminActionInput => ({
  action: 'impersonate', byUid: 'admin1', tenantId: 'scs', targetUid: 'u2', ip: '203.0.113.5', userAgent: 'UA',
  functionName: 'createCustomToken', ...over,
});

const seedAdminAction = (action: string, minutesAgo: number, n = 1): void => {
  for (let k = 0; k < n; k++) {
    db.seed(`${SecurityActivityCollection}/${action}${minutesAgo}_${k}`, {
      type: 'adminAction', tenants: ['scs'], uid: 'admin1', at: new Date(NOW.getTime() - minutesAgo * 60_000 - k).toISOString(),
      details: { action, by: 'admin1', target: '' },
    });
  }
};

beforeEach(() => {
  db = new FakeFirestore();
  dbRef.current = db;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  raiseMock.raise.mockReset().mockResolvedValue(undefined);
  db.seed(`${AppConfigCollection}/scs`, { security: { allowedCountries: ['CH'] } });
  db.seed(`${UserCollection}/admin1`, { tenants: ['scs'], personKey: 'pa', roles: { admin: true } });
  db.seed(`${UserCollection}/u2`, { tenants: ['scs'], personKey: 'p2', roles: { registered: true } });
  db.seed(`${UserCollection}/admin2`, { tenants: ['scs'], personKey: 'pb', roles: { admin: true } });
});
afterEach(() => { vi.useRealTimers(); });

describe('recordAdminAction', () => {
  it('an impersonation raises adminAction with rule impersonation', async () => {
    await recordAdminAction(input({}));
    expect(current('adminAction')[0]).toMatchObject({
      uid: 'admin1', functionName: 'createCustomToken', country: 'CH',
      details: { action: 'impersonate', by: 'admin1', target: 'u2', targetPersonKey: 'p2' },
    });
    expect(raised()).toHaveLength(1);
    expect(raised()[0]).toMatchObject({ type: 'adminAction', subject: 'admin1', rules: ['impersonation'], score: 60 });
    expect(raised()[0].fields?.details).toMatchObject({ action: 'impersonate' });
    expect(current('credentialChange')).toEqual([]);
  });

  it('the third impersonation in the hour adds adminBurst', async () => {
    seedAdminAction('impersonate', 20, 2);
    await recordAdminAction(input({}));
    expect(raised()[0].rules).toEqual(['impersonation', 'adminBurst']);
  });

  it('setPassword on an admin target scores 90 (high) and records a credentialChange of the target', async () => {
    await recordAdminAction(input({ action: 'setPassword', targetUid: 'admin2', functionName: 'setPassword' }));
    expect(raised()[0]).toMatchObject({ rules: ['adminSetCredential', 'targetPrivileged'], score: 90 });
    const cred = current('credentialChange');
    expect(cred).toHaveLength(1);
    expect(cred[0]).toMatchObject({ uid: 'admin2', personKey: 'pb', details: { kind: 'password', by: 'admin1', action: 'setPassword' } });
  });

  it('listUsers 19 times raises nothing; the 20th raises adminBurst', async () => {
    seedAdminAction('listUsers', 30, 18);
    await recordAdminAction(input({ action: 'listUsers', targetUid: '', functionName: 'listBkUsers' }));
    expect(raised()).toEqual([]);
    expect(current('adminAction')).toHaveLength(1);

    // the 20th: the 18 seeded and the 19th just recorded are in the hour
    await recordAdminAction(input({ action: 'listUsers', targetUid: '', functionName: 'getUidByEmail' }));
    expect(raised()).toHaveLength(1);
    expect(raised()[0].rules).toEqual(['adminBurst']);
  });

  it('a denied action is recorded and raises nothing', async () => {
    await recordAdminAction(input({ action: 'setPassword', targetUid: 'admin2', denied: true, functionName: 'setPassword' }));
    expect(current('adminAction')[0]).toMatchObject({ details: { action: 'setPassword', denied: 'true', target: 'admin2' } });
    expect(current('credentialChange')).toEqual([]);
    expect(raised()).toEqual([]);
  });

  it('denied actions do not count towards adminBurst', async () => {
    for (let k = 0; k < 2; k++) {
      db.seed(`${SecurityActivityCollection}/denied${k}`, {
        type: 'adminAction', tenants: ['scs'], uid: 'admin1', at: new Date(NOW.getTime() - 60_000 * (k + 1)).toISOString(),
        details: { action: 'impersonate', by: 'admin1', target: 'u2', denied: 'true' },
      });
    }
    await recordAdminAction(input({}));
    expect(raised()[0].rules).toEqual(['impersonation']);
  });

  it('an impersonated admin session tags the activity and the event', async () => {
    await recordAdminAction(input({ impersonatedBy: 'op1' }));
    expect(current('adminAction')[0]).toMatchObject({ impersonatedBy: 'op1' });
    expect(raised()[0].fields?.details).toMatchObject({ impersonatedBy: 'op1' });
  });

  it('reads the tenant from the admin when none is given, and a swap records a credentialChange of both accounts', async () => {
    await recordAdminAction(input({ action: 'swapLoginEmail', tenantId: '', targetUid: 'u2', secondTargetUid: 'admin2', functionName: 'swapLoginEmail' }));
    expect(current('adminAction')[0]).toMatchObject({ tenants: ['scs'], details: { target: 'u2', secondTarget: 'admin2' } });
    expect(raised()[0]).toMatchObject({ rules: ['adminSetCredential', 'targetPrivileged'], score: 90, tenants: ['scs'] });
    expect(current('credentialChange').map((a) => a.uid).sort()).toEqual(['admin2', 'u2']);
  });

  it('records nothing without a uid and never throws', async () => {
    await recordAdminAction(input({ byUid: '' }));
    expect(activities()).toEqual([]);
    dbRef.current = { collection: () => { throw new Error('down'); } };
    await expect(recordAdminAction(input({}))).resolves.toBeUndefined();
  });
});
