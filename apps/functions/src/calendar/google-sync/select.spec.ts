import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeFirestore } from '../../security/testing/firestore-fake';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => dbRef.current,
}));

import { loadSyncContext, loadViewEvents } from './select';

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

  it('skips an invitation whose event is gone', async () => {
    expect(await loadViewEvents(await loadSyncContext('t1', 'p1', '20270105'))).toEqual([]);
  });
});
