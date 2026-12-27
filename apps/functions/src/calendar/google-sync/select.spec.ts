import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeFirestore } from '../../security/testing/firestore-fake';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => dbRef.current,
}));

import { loadSyncContext, loadTenantEvents, loadViewEvents } from './select';

let db: FakeFirestore;
const calevent = (patch: object) => ({ tenants: ['t1'], isArchived: false, startDate: '20270105', calendars: ['c1'], ...patch });

beforeEach(() => {
  db = new FakeFirestore();
  dbRef.current = db;
  db.seed('memberships/m1', { memberKey: 'p1', memberModelType: 'person', isArchived: false, tenants: ['t1'], orgModelType: 'org', orgKey: 'o1' });
  db.seed('memberships/m2', { memberKey: 'p1', memberModelType: 'person', isArchived: false, tenants: ['t2'], orgModelType: 'org', orgKey: 'o2' });
  db.seed('calendars/c1', { owner: 'org.o1', isArchived: false, tenants: ['t1'] });
  db.seed('calendars/c2', { owner: 'org.o2', isArchived: false, tenants: ['t1'] });
  db.seed('invitations/i1', { inviteeKey: 'p1', isArchived: false, tenants: ['t1'], caleventKey: 'invited' });
  db.seed('invitations/i2', { inviteeKey: 'p1', isArchived: false, tenants: ['t2'], caleventKey: 'foreignInvite' });
});

describe('loadSyncContext', () => {
  it('resolves calendars, invitations and window within the tenant', async () => {
    expect(await loadSyncContext('t1', 'p1', '20270105')).toEqual({
      tenantId: 't1', personKey: 'p1', allowedCalendarKeys: ['c1'], invitedEventKeys: ['invited'],
      from: '20261005', to: '20280105',
    });
  });
});

describe('loadViewEvents', () => {
  it('loads calendar, personal and invited events once each', async () => {
    db.seed('calevents/cal', calevent({}));
    db.seed('calevents/otherTenant', calevent({ tenants: ['t2'] }));
    db.seed('calevents/otherCalendar', calevent({ calendars: ['c2'] }));
    db.seed('calevents/mine', calevent({ calendars: [], responsiblePersons: [{ key: 'p1' }] }));
    db.seed('calevents/theirs', calevent({ calendars: [], responsiblePersons: [{ key: 'p2' }] }));
    db.seed('calevents/invited', calevent({ calendars: ['c2'] }));
    db.seed('calevents/foreignInvite', calevent({ calendars: ['c2'] }));

    const events = await loadViewEvents(await loadSyncContext('t1', 'p1', '20270105'));
    expect(events.map(e => e.okey).sort()).toEqual(['cal', 'invited', 'mine']);
  });

  it('finds a self sign-up in a foreign calendar without an invitation', async () => {
    db.seed('calevents/signedUp', calevent({ calendars: ['c2'], attendees: [{ person: { key: 'p1' }, state: 'accepted' }] }));

    const events = await loadViewEvents(await loadSyncContext('t1', 'p1', '20270105'));
    expect(events.map(e => e.okey)).toEqual(['signedUp']);
  });

  it('filters tenant events loaded once for several members', async () => {
    db.seed('calevents/cal', calevent({}));
    db.seed('calevents/archived', calevent({ isArchived: true }));
    db.seed('calevents/old', calevent({ startDate: '20200101' }));
    db.seed('calevents/otherTenant', calevent({ tenants: ['t2'] }));
    const tenantEvents = await loadTenantEvents('t1', '20261005', '20280105');
    expect(tenantEvents.map(e => e.okey)).toEqual(['cal']);

    const ctx = await loadSyncContext('t1', 'p1', '20270105');
    db.seed('calevents/later', calevent({}));
    expect((await loadViewEvents(ctx, tenantEvents)).map(e => e.okey)).toEqual(['cal']);
  });

  it('gives a user without a person nothing', async () => {
    db.seed('calevents/cal', calevent({}));
    db.seed('invitations/i3', { inviteeKey: '', isArchived: false, tenants: ['t1'], caleventKey: 'cal' });

    const ctx = await loadSyncContext('t1', '', '20270105');
    expect(ctx.invitedEventKeys).toEqual([]);
    expect(await loadViewEvents(ctx)).toEqual([]);
  });

  it('skips an invitation whose event is gone', async () => {
    expect(await loadViewEvents(await loadSyncContext('t1', 'p1', '20270105'))).toEqual([]);
  });
});
