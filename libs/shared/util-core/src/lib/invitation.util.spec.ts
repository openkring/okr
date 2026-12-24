import { describe, expect, it } from 'vitest';

import { CalEventModel, InvitationModel } from '@okr/shared-models';

import { candidateInvitationsOf, countableInvitationsOf, isCandidateInvitation, isCountableInvitation, isOpenInvitation, openInvitationsOf } from './invitation.util';
import { addDuration, DateFormat, getTodayStr } from './date.util';

const ME = 'person-me';
const TODAY = getTodayStr(DateFormat.StoreDate);
const PAST = '20200101';
const FUTURE = '29991231';

function invitation(overrides: Partial<InvitationModel> = {}): InvitationModel {
  return Object.assign(new InvitationModel('scs'), {
    okey: 'inv-1',
    inviteeKey: ME,
    caleventKey: 'event-1',
    date: FUTURE,
    state: 'pending',
  }, overrides);
}

describe('isOpenInvitation', () => {
  it('accepts a pending future invitation addressed to the person', () => {
    expect(isOpenInvitation(invitation(), ME)).toBe(true);
  });

  it('accepts an invitation for an event happening today', () => {
    expect(isOpenInvitation(invitation({ date: TODAY }), ME)).toBe(true);
  });

  it('rejects an invitation for a past event', () => {
    expect(isOpenInvitation(invitation({ date: PAST }), ME)).toBe(false);
  });

  it('rejects an answered invitation', () => {
    expect(isOpenInvitation(invitation({ state: 'accepted' }), ME)).toBe(false);
    expect(isOpenInvitation(invitation({ state: 'declined' }), ME)).toBe(false);
  });

  it('rejects an archived invitation', () => {
    expect(isOpenInvitation(invitation({ isArchived: true }), ME)).toBe(false);
  });

  it('rejects an invitation addressed to somebody else', () => {
    expect(isOpenInvitation(invitation({ inviteeKey: 'person-other' }), ME)).toBe(false);
  });

  it('rejects everything when there is no signed-in person', () => {
    expect(isOpenInvitation(invitation(), '')).toBe(false);
  });
});

describe('openInvitationsOf', () => {
  it('keeps only the open ones', () => {
    const open = invitation({ okey: 'open' });
    const list = [
      open,
      invitation({ okey: 'answered', state: 'accepted' }),
      invitation({ okey: 'past', date: PAST }),
      invitation({ okey: 'theirs', inviteeKey: 'person-other' }),
    ];
    expect(openInvitationsOf(list, ME).map(i => i.okey)).toEqual(['open']);
  });

  it('returns an empty list for an empty input', () => {
    expect(openInvitationsOf([], ME)).toEqual([]);
  });
});


function event(overrides: Partial<CalEventModel> = {}): CalEventModel {
  return Object.assign(new CalEventModel('scs'), { okey: 'event-1', startDate: FUTURE, endDate: '' }, overrides);
}

describe('isCountableInvitation', () => {
  it('counts a pending invitation for an open event', () => {
    expect(isCountableInvitation(invitation(), ME, event())).toBe(true);
  });

  it('counts today\'s pending invitation for an event happening today', () => {
    expect(isCountableInvitation(invitation({ date: TODAY }), ME, event({ startDate: TODAY }))).toBe(true);
  });

  it('does not count a locked invitation', () => {
    expect(isCountableInvitation(invitation({ isLocked: true }), ME, event())).toBe(false);
  });

  it('does not count an invitation that is not open', () => {
    expect(isCountableInvitation(invitation({ state: 'accepted' }), ME, event())).toBe(false);
  });

  it('does not count an invitation for a cancelled event', () => {
    expect(isCountableInvitation(invitation(), ME, event({ state: 'cancelled' }))).toBe(false);
  });

  it('does not count an invitation for a locked event', () => {
    expect(isCountableInvitation(invitation(), ME, event({ isLocked: true }))).toBe(false);
  });

  it('does not count an invitation for an event that is over', () => {
    expect(isCountableInvitation(invitation(), ME, event({ startDate: PAST, endDate: '20200102' }))).toBe(false);
  });

  it('does not count an invitation for an event imported from an external calendar (spec 1.240)', () => {
    expect(isCountableInvitation(invitation(), ME, event({ externalUid: 'uid-1@example.org' }))).toBe(false);
  });

  it('does not count an invitation for an archived event', () => {
    expect(isCountableInvitation(invitation(), ME, event({ isArchived: true }))).toBe(false);
  });

  it('does not count an invitation whose event was deleted (null)', () => {
    expect(isCountableInvitation(invitation(), ME, null)).toBe(false);
  });

  it('does not count an invitation whose event is not loaded (undefined)', () => {
    expect(isCountableInvitation(invitation(), ME, undefined)).toBe(false);
  });

  it('counts day 2 of a running multi-day event (the event\'s last day decides, not the invitation date)', () => {
    const yesterday = addDuration(TODAY, { days: -1 });
    expect(isCountableInvitation(invitation({ date: yesterday }), ME, event({ startDate: yesterday, endDate: FUTURE }))).toBe(true);
  });

  it('counts an invitation without caleventKey, whatever the event argument', () => {
    expect(isCountableInvitation(invitation({ caleventKey: '' }), ME, null)).toBe(true);
    expect(isCountableInvitation(invitation({ caleventKey: '' }), ME, undefined)).toBe(true);
  });
});

describe('countableInvitationsOf', () => {
  it('keeps only the answerable ones, looking each event up by caleventKey', () => {
    const events = new Map<string, CalEventModel | null>([
      ['ev-open', event({ okey: 'ev-open' })],
      ['ev-cancelled', event({ okey: 'ev-cancelled', state: 'cancelled' })],
      ['ev-deleted', null],
    ]);
    const list = [
      invitation({ okey: 'a', caleventKey: 'ev-open' }),
      invitation({ okey: 'b', caleventKey: 'ev-cancelled' }),
      invitation({ okey: 'c', caleventKey: 'ev-deleted' }),
      invitation({ okey: 'd', caleventKey: 'ev-not-loaded' }),
      invitation({ okey: 'e', caleventKey: '' }),
      invitation({ okey: 'f', caleventKey: 'ev-open', state: 'declined' }),
    ];
    expect(countableInvitationsOf(list, ME, events).map(i => i.okey)).toEqual(['a', 'e']);
  });

  it('returns an empty list for an empty input', () => {
    expect(countableInvitationsOf([], ME, new Map())).toEqual([]);
  });
});

// The server runs in UTC and passes its Europe/Zurich "today" (spec 1.127 B1, Task 7 fix round 1).
describe('explicit today (server badge ledger)', () => {
  const today = '20261101';
  const yesterday = '20261031';

  it('isOpenInvitation measures "past" against the given day', () => {
    expect(isOpenInvitation(invitation({ date: yesterday }), ME, today)).toBe(false);
    expect(isOpenInvitation(invitation({ date: today }), ME, today)).toBe(true);
    expect(isOpenInvitation(invitation({ date: yesterday }), ME, yesterday)).toBe(true);
  });

  it('isCountableInvitation passes the day on to the event check', () => {
    const ev = Object.assign(new CalEventModel('scs'), { startDate: yesterday, endDate: '' });
    expect(isCountableInvitation(invitation({ date: today }), ME, ev, today)).toBe(false);
    expect(isCountableInvitation(invitation({ date: yesterday }), ME, ev, yesterday)).toBe(true);
  });

  it('countableInvitationsOf passes the day on', () => {
    const ev = Object.assign(new CalEventModel('scs'), { startDate: yesterday, endDate: '' });
    const events = new Map<string, CalEventModel | null>([['event-1', ev]]);
    expect(countableInvitationsOf([invitation({ date: yesterday })], ME, events, today)).toHaveLength(0);
    expect(countableInvitationsOf([invitation({ date: yesterday })], ME, events, yesterday)).toHaveLength(1);
  });
});

describe('openInvitationsOf today', () => {
  it('uses the given day, not the local clock', () => {
    const inv = { inviteeKey: 'p', state: 'pending', isArchived: false, date: '20261031' } as unknown as InvitationModel;
    expect(openInvitationsOf([inv], 'p', '20261031')).toHaveLength(1);
    expect(openInvitationsOf([inv], 'p', '20261101')).toHaveLength(0);
  });
});

describe('isCandidateInvitation', () => {
  const D = '20261222';
  it('keeps an event invitation dated within the look-back, drops an older one', () => {
    expect(isCandidateInvitation(invitation({ date: '20261201' }), ME, D)).toBe(true);
    expect(isCandidateInvitation(invitation({ date: '20261121' }), ME, D)).toBe(true);
    expect(isCandidateInvitation(invitation({ date: '20261120' }), ME, D)).toBe(false);
  });

  it('keeps the open-invitation date rule without a caleventKey', () => {
    expect(isCandidateInvitation(invitation({ caleventKey: '', date: '20261221' }), ME, D)).toBe(false);
    expect(isCandidateInvitation(invitation({ caleventKey: '', date: D }), ME, D)).toBe(true);
  });

  it('drops answered, archived and foreign invitations', () => {
    expect(isCandidateInvitation(invitation({ state: 'accepted' }), ME, D)).toBe(false);
    expect(isCandidateInvitation(invitation({ isArchived: true }), ME, D)).toBe(false);
    expect(isCandidateInvitation(invitation(), 'someone-else', D)).toBe(false);
    expect(candidateInvitationsOf([invitation()], '', D)).toEqual([]);
  });
});
