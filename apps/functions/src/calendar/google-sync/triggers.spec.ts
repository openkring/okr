import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeFirestore } from '../../security/testing/firestore-fake';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => dbRef.current,
}));
const logger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock('firebase-functions/v2', () => ({ logger }));

import { sealToken } from '../../external-doc/token-crypto';
import { disconnectSync, type DisconnectDeps } from './callable';
import { CALSYNC_SECRETS } from './secrets';
import { SyncBusyError } from './store';
import {
  handleCaleventWritten, handleCommentWritten, handleSyncDeleted, onCalendarSyncComment, onCalendarSyncDeleted,
  onCalendarSyncEvent, type TriggerDeps,
} from './triggers';

const TOKEN_KEY = Buffer.alloc(32, 7).toString('base64');

let db: FakeFirestore;
let syncEvent: ReturnType<typeof vi.fn>;
let deps: TriggerDeps;

const sync = (id: string, tenantId: string, state = 'active') =>
  db.seed(`calendar-syncs/${id}`, { tenants: [tenantId], personKey: `p-${id}`, accountEmail: `${id}@example.com`, state, syncedAt: '', error: '' });
const synced = () => syncEvent.mock.calls.map(c => `${c[0]}:${c[1]}`).sort();

beforeEach(() => {
  vi.clearAllMocks();
  db = new FakeFirestore();
  dbRef.current = db;
  syncEvent = vi.fn(async () => undefined);
  deps = { syncEvent, disconnectSync: vi.fn(async () => undefined) };
});

describe('calevent writes', () => {
  beforeEach(() => {
    sync('u1_t1', 't1');
    sync('u2_t1', 't1');
    sync('u3_t1', 't1', 'error');
    sync('u4_t1', 't1', 'revoked');
    sync('u5_t2', 't2');
    sync('u6_t3', 't3');
  });

  it('syncs the event for every active sync of its tenants, before and after the write', async () => {
    await handleCaleventWritten('e1', { tenants: ['t1'] }, { tenants: ['t2'] }, deps);
    expect(synced()).toEqual(['u1_t1:e1', 'u2_t1:e1', 'u5_t2:e1']);
  });

  it('handles a deleted event by its former tenants', async () => {
    await handleCaleventWritten('e1', { tenants: ['t2'] }, undefined, deps);
    expect(synced()).toEqual(['u5_t2:e1']);
  });

  it('asks once and does nothing when nobody is connected', async () => {
    const collection = vi.spyOn(db, 'collection');
    await handleCaleventWritten('e1', undefined, { tenants: ['t9'] }, deps);
    expect(collection).toHaveBeenCalledTimes(1);
    expect(syncEvent).not.toHaveBeenCalled();
  });

  it('goes on after a member fails or is busy, and leaves a busy one active for the full run', async () => {
    syncEvent.mockImplementation(async (id: string) => {
      if (id === 'u1_t1') throw new SyncBusyError();
      if (id === 'u2_t1') throw new Error('secret content');
    });
    await expect(handleCaleventWritten('e1', undefined, { tenants: ['t1', 't2'] }, deps)).resolves.toBeUndefined();
    expect(synced()).toEqual(['u1_t1:e1', 'u2_t1:e1', 'u5_t2:e1']);
    expect(db.dump('calendar-syncs/u1_t1')?.['state']).toBe('active');
    expect(JSON.stringify([logger.warn.mock.calls, logger.error.mock.calls])).not.toContain('secret content');
  });
});

describe('comment writes', () => {
  beforeEach(() => sync('u1_t1', 't1'));

  it('syncs the event a comment hangs on, also when the comment is deleted', async () => {
    await handleCommentWritten(undefined, { parentKey: 'calevent.e1', tenants: ['t1'] }, deps);
    await handleCommentWritten({ parentKey: 'calevent.e2', tenants: ['t1'] }, undefined, deps);
    expect(synced()).toEqual(['u1_t1:e1', 'u1_t1:e2']);
  });

  it('ignores a comment on anything else, without a query', async () => {
    const collection = vi.spyOn(db, 'collection');
    await handleCommentWritten(undefined, { parentKey: 'person.p1', tenants: ['t1'] }, deps);
    expect(collection).not.toHaveBeenCalled();
    expect(syncEvent).not.toHaveBeenCalled();
  });
});

describe('a deleted sync row', () => {
  let revokeToken: ReturnType<typeof vi.fn>;
  let deleteCalendar: ReturnType<typeof vi.fn>;
  let real: TriggerDeps;

  beforeEach(() => {
    revokeToken = vi.fn(async () => undefined);
    deleteCalendar = vi.fn(async () => undefined);
    const google: DisconnectDeps = {
      secrets: () => ({ clientId: 'cid', clientSecret: 'cs', tokenKey: TOKEN_KEY, signingKey: TOKEN_KEY }),
      refreshAccess: async () => 'access',
      deleteCalendar,
      revokeToken,
      otherGrantInUse: async () => false,
    };
    real = { syncEvent, disconnectSync: (id, email, opts) => disconnectSync(id, email, google, opts) };
  });

  const leftovers = () => {
    db.seed('provider-tokens/calsync_u1_t1', { sealed: sealToken('refresh', TOKEN_KEY, 'calsync_u1_t1') });
    db.seed('_calendarSyncState/u1_t1', { calendarId: 'cal1' });
    db.seed('_calendarSyncState/u1_t1/events/e1', { hash: 'h' });
  };

  it('removes calendar, grant, token and state', async () => {
    leftovers();
    await handleSyncDeleted('u1_t1', 'anna@example.com', real);
    expect(deleteCalendar).toHaveBeenCalledWith('access', 'cal1');
    expect(revokeToken).toHaveBeenCalledWith('refresh');
    expect(db.dump('provider-tokens/calsync_u1_t1')).toBeUndefined();
    expect(db.dump('_calendarSyncState/u1_t1')).toBeUndefined();
    expect(db.dump('_calendarSyncState/u1_t1/events/e1')).toBeUndefined();
  });

  it('does nothing to Google when disconnect had deleted the row itself', async () => {
    await handleSyncDeleted('u1_t1', 'anna@example.com', real);
    expect(deleteCalendar).not.toHaveBeenCalled();
    expect(revokeToken).not.toHaveBeenCalled();
    expect(db.dump('_calendarSyncState/u1_t1')).toBeUndefined();
  });

  it('leaves a connection that was made again in the meantime alone', async () => {
    leftovers();
    sync('u1_t1', 't1');
    await handleSyncDeleted('u1_t1', 'anna@example.com', real);
    expect(deleteCalendar).not.toHaveBeenCalled();
    expect(revokeToken).not.toHaveBeenCalled();
    expect(db.dump('calendar-syncs/u1_t1')).toBeDefined();
    expect(db.dump('provider-tokens/calsync_u1_t1')).toBeDefined();
  });

  it('rethrows a busy sync so that the trigger is retried', async () => {
    deps.disconnectSync = vi.fn(async () => { throw new SyncBusyError(); });
    await expect(handleSyncDeleted('u1_t1', 'anna@example.com', deps)).rejects.toBeInstanceOf(SyncBusyError);
  });
});

describe('trigger options', () => {
  it('binds the secrets and allows for the lock wait and a refill', () => {
    for (const fn of [onCalendarSyncEvent, onCalendarSyncComment, onCalendarSyncDeleted]) {
      const endpoint = fn.__endpoint;
      expect(endpoint.timeoutSeconds).toBe(540);
      expect(endpoint.secretEnvironmentVariables?.map(s => s.key)).toEqual(CALSYNC_SECRETS.map(s => s.name));
    }
    expect(onCalendarSyncEvent.__endpoint.eventTrigger?.retry).toBe(false);
    expect(onCalendarSyncComment.__endpoint.eventTrigger?.retry).toBe(false);
    expect(onCalendarSyncDeleted.__endpoint.eventTrigger?.retry).toBe(true);
  });
});
