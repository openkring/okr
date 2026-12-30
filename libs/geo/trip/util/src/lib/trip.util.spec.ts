import { describe, it, expect } from 'vitest';
import { AvatarInfo, TripModel } from '@okr/shared-models';
import {
  tripListTitleKey,
  newTrip,
  newTripName,
  copyTrip,
  getTripLabel,
  getTripIndex,
  groupTripsByDay,
  getBoatSeats,
  isCoxOptional,
  toCoxedType,
  hasParticipant,
  isSameParticipant,
  uniqueParticipants,
  isTripDeleted,
  matchesStateFilter,
  compareTripDate,
  formatTripTime,
  isTripEditable,
  findOpenTripForBoat,
  TRIP_EDIT_WINDOW_MS,
  crewTrackDeadline,
  withoutTrackLink,
} from './trip.util';

const TENANT = 'test-tenant';

function makeTrip(overrides: Partial<TripModel> = {}): TripModel {
  const trip = new TripModel(TENANT);
  trip.startDate = '20240601';
  trip.startTime = '0830';
  trip.state = 'open';
  return Object.assign(trip, overrides);
}

describe('newTrip', () => {
  it('creates a trip with state draft', () => {
    const trip = newTrip(TENANT);
    expect(trip.state).toBe('draft');
    expect(trip.tenants).toContain(TENANT);
    expect(trip.startDate).toMatch(/^\d{8}$/);
    // newTrip stores the current time via getCurrentTime() in HH:mm format (DateFormat.Time)
    expect(trip.startTime).toMatch(/^\d{2}:\d{2}$/);
  });

  it('defaults type to empty string', () => {
    expect(newTrip(TENANT).type).toBe('');
  });

  it('sets the type when provided (list partition, e.g. logbuch)', () => {
    expect(newTrip(TENANT, 'logbuch').type).toBe('logbuch');
  });
});

describe('copyTrip', () => {
  const source = () => makeTrip({
    okey: 'trip-1',
    name: '202406010830Skiff',
    index: 'r:Skiff',
    notes: 'nur diese Fahrt',
    endDate: '20240601',
    endTime: '10:15',
    state: 'closed',
    distance: 12,
    customLocationLabel: 'Rheinfall',
    resource: { key: 'boat-1', name1: 'Skiff', name2: 'Nr. 3', label: '', modelType: 'resource', type: 'rboat', subType: 'b1x' },
    participants: [{ key: 'p1', name1: 'Anna', name2: 'Muster', label: '', modelType: 'person', type: '', subType: '' }],
    locations: [{ key: 'l1', name1: '12', name2: 'Rheinfall', label: '', modelType: 'location', type: '', subType: '' }],
  });

  it('carries over boat, participants, locations and distance', () => {
    const copy = copyTrip(source(), TENANT);
    expect(copy.resource?.key).toBe('boat-1');
    expect(copy.participants.map((p) => p.key)).toEqual(['p1']);
    expect(copy.locations.map((l) => l.key)).toEqual(['l1']);
    expect(copy.customLocationLabel).toBe('Rheinfall');
    expect(copy.distance).toBe(12);
    expect(copy.type).toBe(source().type);
  });

  it('carries the cox over and leaves a trip without one without the field', () => {
    const cox = { key: 'c1', name1: 'Carla', name2: 'Cox', label: '', modelType: 'person', type: '', subType: '' };
    expect(copyTrip({ ...source(), cox } as TripModel, TENANT).cox?.key).toBe('c1');
    expect('cox' in copyTrip(source(), TENANT)).toBe(false);
  });

  it('does not carry the track request or link over', () => {
    const copy = copyTrip(
      { ...source(), trackRequest: { personKey: 'p1' }, trackKey: 'track-1' } as TripModel,
      TENANT,
    );
    expect(copy.trackRequest).toBeUndefined();
    expect(copy.trackKey).toBeUndefined();
  });

  it('drops the identity and the end of the copied trip', () => {
    const copy = copyTrip(source(), TENANT);
    expect(copy.okey).toBe('');
    expect(copy.name).toBe('');
    expect(copy.index).toBe('');
    expect(copy.notes).toBe('');
    expect(copy.endDate).toBe('');
    expect(copy.endTime).toBe('');
    expect(copy.state).toBe('draft');
    expect(copy.startDate).toMatch(/^\d{8}$/);
  });

  it('deep-copies the avatar lists so editing the copy leaves the original alone', () => {
    const original = source();
    const copy = copyTrip(original, TENANT);
    copy.participants[0].name1 = 'Berta';
    copy.locations.push({ key: 'l2', name1: '3', name2: 'Steg', label: '', modelType: 'location', type: '', subType: '' });
    expect(original.participants[0].name1).toBe('Anna');
    expect(original.locations).toHaveLength(1);
  });

  it('copies a trip without a boat', () => {
    const copy = copyTrip(makeTrip(), TENANT);
    expect(copy.resource).toBeUndefined();
    expect(copy.participants).toEqual([]);
  });
});

describe('getTripLabel', () => {
  it('formats date and time as dd.MM.yyyy HH:mm', () => {
    expect(getTripLabel(makeTrip())).toBe('01.06.2024 08:30');
  });

  it('accepts a startTime that already carries a colon', () => {
    expect(getTripLabel(makeTrip({ startTime: '07:24' }))).toBe('01.06.2024 07:24');
  });

  it('omits what is missing instead of printing a broken date', () => {
    expect(getTripLabel(makeTrip({ startTime: '' }))).toBe('01.06.2024');
    expect(getTripLabel(makeTrip({ startDate: '' }))).toBe('08:30');
    expect(getTripLabel(undefined)).toBe('');
  });
});

describe('newTripName', () => {
  it('formats yyyymmddhhmmboatname', () => {
    const trip = makeTrip({ resource: { key: 'r1', name1: 'Skiff', name2: '', modelType: 'resource', type: 'rboat', subType: '', label: 'Skiff' } });
    expect(newTripName(trip)).toBe('202406010830Skiff');
  });

  it('uses empty string when resource is undefined', () => {
    const trip = makeTrip();
    expect(newTripName(trip)).toBe('202406010830');
  });
});

describe('getTripIndex', () => {
  it('includes boat name, date and participant names', () => {
    const trip = makeTrip({
      resource: { key: 'r1', name1: '', name2: 'Skiff', modelType: 'resource', type: 'rboat', subType: '', label: 'Skiff' },
      participants: [
        { key: 'p1', name1: 'Anna', name2: 'Müller', modelType: 'person', type: '', subType: '', label: 'Anna Müller' },
        { key: 'p2', name1: 'Max', name2: 'Muster', modelType: 'person', type: '', subType: '', label: 'Max Muster' },
      ],
    });
    const idx = getTripIndex(trip);
    expect(idx).toContain('Skiff');
    expect(idx).toContain('20240601');
    expect(idx).toContain('Anna Müller');
    expect(idx).toContain('Max Muster');
  });

  it('indexes the cox like a crew member', () => {
    const trip = makeTrip({
      participants: [{ key: 'p1', name1: 'Anna', name2: 'Müller', modelType: 'person', type: '', subType: '', label: '' }],
      cox: { key: 'c1', name1: 'Carla', name2: 'Cox', modelType: 'person', type: '', subType: '', label: '' },
    });
    expect(getTripIndex(trip)).toContain('Carla Cox');
  });

  it('indexes keyless participants as guest, with the name when present', () => {
    const trip = makeTrip({
      participants: [
        { key: '', name1: 'Anna', name2: 'Müller', modelType: 'person', type: '', subType: '', label: '' },
        { key: '', name1: '', name2: '', modelType: 'person', type: '', subType: '', label: '' },
      ],
    });
    const idx = getTripIndex(trip);
    expect(idx).toContain('p:guest Gast Anna Müller,guest Gast');
  });

  it('returns index without participants when array is empty', () => {
    const trip = makeTrip({
      resource: { key: 'r1', name1: '', name2: 'Skiff', modelType: 'resource', type: 'rboat', subType: '', label: 'Skiff' },
    });
    const idx = getTripIndex(trip);
    expect(idx).toContain('Skiff');
    expect(idx).not.toContain('p:');
  });
});

describe('formatTripTime', () => {
  it('converts 0830 to 08:30', () => {
    expect(formatTripTime('0830')).toBe('08:30');
  });

  it('returns input unchanged for non 4-char strings', () => {
    expect(formatTripTime('')).toBe('');
    expect(formatTripTime('083')).toBe('083');
  });
});

describe('isTripDeleted', () => {
  it.each(['deleted', 'deleted.permanent'])('%s is gone from the lists', (state) => {
    expect(isTripDeleted(state)).toBe(true);
  });

  it.each(['open', 'closed', 'closed.corr', 'deleted.corr', 'deleted.corr.rev', '', undefined])('%s stays', (state) => {
    expect(isTripDeleted(state)).toBe(false);
  });
});

describe('matchesStateFilter', () => {
  it('all matches everything', () => {
    expect(matchesStateFilter('open', 'all')).toBe(true);
    expect(matchesStateFilter('deleted', 'all')).toBe(true);
  });

  it('revised matches .rev suffix', () => {
    expect(matchesStateFilter('open.rev', 'revised')).toBe(true);
    expect(matchesStateFilter('closed.rev', 'revised')).toBe(true);
    expect(matchesStateFilter('open', 'revised')).toBe(false);
  });

  it('corrected matches .corr suffix', () => {
    expect(matchesStateFilter('closed.corr', 'corrected')).toBe(true);
    expect(matchesStateFilter('open', 'corrected')).toBe(false);
  });

  it('cancelled matches the deleted state', () => {
    expect(matchesStateFilter('deleted', 'cancelled')).toBe(true);
    expect(matchesStateFilter('deleted.permanent', 'cancelled')).toBe(false);
    expect(matchesStateFilter('open', 'cancelled')).toBe(false);
  });

  it('exact state match otherwise', () => {
    expect(matchesStateFilter('open', 'open')).toBe(true);
    expect(matchesStateFilter('closed', 'open')).toBe(false);
    expect(matchesStateFilter('deleted', 'deleted')).toBe(true);
  });
});

describe('compareTripDate', () => {
  it('sorts by startDate + startTime descending', () => {
    const a = makeTrip({ startDate: '20240601', startTime: '0800' });
    const b = makeTrip({ startDate: '20240601', startTime: '0900' });
    const c = makeTrip({ startDate: '20240602', startTime: '0800' });
    const trips = [a, b, c];
    trips.sort(compareTripDate);
    expect(trips[0]).toBe(c);
    expect(trips[1]).toBe(b);
    expect(trips[2]).toBe(a);
  });

  it('returns 0 for equal date and time', () => {
    const a = makeTrip({ startDate: '20240601', startTime: '0800' });
    const b = makeTrip({ startDate: '20240601', startTime: '0800' });
    expect(compareTripDate(a, b)).toBe(0);
  });
});

describe('isTripEditable', () => {
  // reference "now": 2024-06-01 12:00:00 local time
  const now = new Date(2024, 5, 1, 12, 0, 0).getTime();

  it('is editable when the trip has no endDate/endTime (not yet ended)', () => {
    expect(isTripEditable(makeTrip({ endDate: '', endTime: '' }), false, now)).toBe(true);
  });

  it('is editable right after ending', () => {
    // ended at 11:55, 5 min ago
    expect(isTripEditable(makeTrip({ endDate: '20240601', endTime: '1155' }), false, now)).toBe(true);
  });

  it('handles HH:mm endTime (the format getCurrentTime emits)', () => {
    // ended at 11:55, 5 min ago — same instant, but colon-separated
    expect(isTripEditable(makeTrip({ endDate: '20240601', endTime: '11:55' }), false, now)).toBe(true);
    // ended at 11:40, 20 min ago — outside the 15 min window
    expect(isTripEditable(makeTrip({ endDate: '20240601', endTime: '11:40' }), false, now)).toBe(false);
  });

  it('is editable exactly at the 15 min window boundary', () => {
    const endMs = now - TRIP_EDIT_WINDOW_MS;
    const end = new Date(endMs);
    const endTime = `${`${end.getHours()}`.padStart(2, '0')}${`${end.getMinutes()}`.padStart(2, '0')}`;
    expect(isTripEditable(makeTrip({ endDate: '20240601', endTime }), false, now)).toBe(true);
  });

  it('is NOT editable more than 15 min after ending', () => {
    // ended at 11:40, 20 min ago
    expect(isTripEditable(makeTrip({ endDate: '20240601', endTime: '1140' }), false, now)).toBe(false);
  });

  it('is editable anytime for an admin', () => {
    expect(isTripEditable(makeTrip({ endDate: '20240601', endTime: '1140' }), true, now)).toBe(true);
  });
});

describe('groupTripsByDay', () => {
  it('groups trips by startDate descending', () => {
    const t1 = makeTrip({ startDate: '20240601', okey: 't1' });
    const t2 = makeTrip({ startDate: '20240601', okey: 't2' });
    const t3 = makeTrip({ startDate: '20240602', okey: 't3' });
    const groups = groupTripsByDay([t1, t2, t3]);
    expect(groups).toHaveLength(2);
    expect(groups[0].date).toBe('20240602');
    expect(groups[1].date).toBe('20240601');
    expect(groups[1].trips).toHaveLength(2);
  });

  it('sorts the trips within a day newest first, like the days', () => {
    const early = makeTrip({ startDate: '20240601', startTime: '08:00', okey: 'early' });
    const late  = makeTrip({ startDate: '20240601', startTime: '17:30', okey: 'late' });
    const noon  = makeTrip({ startDate: '20240601', startTime: '1200', okey: 'noon' });  // legacy HHmm
    const groups = groupTripsByDay([early, late, noon]);
    expect(groups[0].trips.map(t => t.okey)).toEqual(['late', 'noon', 'early']);
  });
});

describe('findOpenTripForBoat', () => {
  const boat = { key: 'b1' } as TripModel['resource'];

  it('finds an open trip using the same boat', () => {
    const open = makeTrip({ okey: 't1', resource: boat });
    expect(findOpenTripForBoat([open], 'b1')?.okey).toBe('t1');
  });

  it('ignores closed trips and the trip being edited', () => {
    const closed = makeTrip({ okey: 't1', resource: boat, state: 'closed' });
    const own = makeTrip({ okey: 't2', resource: boat });
    expect(findOpenTripForBoat([closed], 'b1')).toBeUndefined();
    expect(findOpenTripForBoat([closed, own], 'b1', 't2')).toBeUndefined();
  });
});

describe('getBoatSeats', () => {
  it('derives the crew size from the rower count', () => {
    expect(getBoatSeats('b1x')).toBe(1);
    expect(getBoatSeats('b2x')).toBe(2);
    expect(getBoatSeats('b2m')).toBe(2);
    expect(getBoatSeats('b4mx')).toBe(4);
    expect(getBoatSeats('b8x')).toBe(8);
  });

  it('adds the cox for a coxed boat', () => {
    expect(getBoatSeats('b2p')).toBe(3);
    expect(getBoatSeats('b8p')).toBe(9);
  });

  it('returns 0 for an unknown or missing subType', () => {
    expect(getBoatSeats('')).toBe(0);
    expect(getBoatSeats(undefined)).toBe(0);
    expect(getBoatSeats('kayak')).toBe(0);
  });
});

describe('crewTrackDeadline', () => {
  it('deadline is end + 7 days across a month end', () =>
    expect(crewTrackDeadline({ endDate: '20261028' })).toBe('20261104'));
  it('deadline empty for an open trip', () => expect(crewTrackDeadline({ endDate: '' })).toBe(''));
});

describe('withoutTrackLink', () => {
  it('drops trackKey and trackRequest, keeps everything else, leaves the input alone', () => {
    const t = Object.assign(new TripModel('scs'), { okey: 'L1', name: 'x', trackKey: 'rec1', trackRequest: { personKey: 'p1' } });
    const out = withoutTrackLink(t);
    expect('trackKey' in out).toBe(false);
    expect('trackRequest' in out).toBe(false);
    expect(out).toMatchObject({ okey: 'L1', name: 'x' });
    expect(t.trackKey).toBe('rec1');
    expect(t.trackRequest).toEqual({ personKey: 'p1' });
  });
  it('is a no-op shape-wise on a trip without a link', () => {
    const t = Object.assign(new TripModel('scs'), { okey: 'L2' });
    expect(withoutTrackLink(t)).toMatchObject({ okey: 'L2' });
  });
});

describe('participants are unique', () => {
  const avatar = (key: string, name1: string, name2: string): AvatarInfo =>
    ({ key, name1, name2, label: '', modelType: 'person', type: '', subType: '' }) as AvatarInfo;
  const anna = avatar('p1', 'Anna', 'Muster');
  const ben = avatar('p2', 'Ben', 'Muster');
  const guest = avatar('', 'Gast', 'Eins');

  it('matches members by key, regardless of name', () => {
    expect(isSameParticipant(anna, { ...anna, name1: 'Anna-Lena' })).toBe(true);
    expect(isSameParticipant(anna, ben)).toBe(false);
  });

  it('matches guests (no key) by name, case-insensitive', () => {
    expect(isSameParticipant(guest, avatar('', 'gast', 'eins'))).toBe(true);
    expect(isSameParticipant(guest, avatar('', 'Gast', 'Zwei'))).toBe(false);
  });

  it('never matches a guest with a member of the same name', () => {
    expect(isSameParticipant(avatar('', 'Anna', 'Muster'), anna)).toBe(false);
  });

  it('hasParticipant finds a person already in the crew', () => {
    expect(hasParticipant([anna, guest], anna)).toBe(true);
    expect(hasParticipant([anna, guest], ben)).toBe(false);
  });

  it('uniqueParticipants keeps the first occurrence of each person', () => {
    expect(uniqueParticipants([anna, ben, anna, guest, guest])).toEqual([anna, ben, guest]);
  });

  it('copyTrip drops a duplicate from the crew', () => {
    const trip = newTrip('scs');
    trip.participants = [anna, anna, ben];
    expect(copyTrip(trip, 'scs').participants).toEqual([anna, ben]);
  });
});

describe('isCoxOptional / toCoxedType', () => {
  it('asks for a cox only on an 8-', () => {
    expect(isCoxOptional('b8m')).toBe(true);
    expect(isCoxOptional('b8x')).toBe(false);
    expect(isCoxOptional('b4m')).toBe(false);
    expect(isCoxOptional('b8p')).toBe(false);
    expect(isCoxOptional(undefined)).toBe(false);
  });

  it('turns an 8- into an 8+ with one more seat', () => {
    expect(toCoxedType('b8m')).toBe('b8p');
    expect(getBoatSeats(toCoxedType('b8m'))).toBe(9);
  });

  it('leaves every other type untouched', () => {
    expect(toCoxedType('b4m')).toBe('b4m');
    expect(toCoxedType('b2mx')).toBe('b2mx');
  });
});

describe('tripListTitleKey', () => {
  it('gives travel, private and tracker their own title', () => {
    expect(tripListTitleKey('travel')).toBe('list_title_travel');
    expect(tripListTitleKey('private')).toBe('list_title_private');
    expect(tripListTitleKey('tracker')).toBe('list_title_tracker');
  });

  it('keeps «Logbuch» for logbuch, all and unknown types', () => {
    expect(tripListTitleKey('logbuch')).toBe('list_title');
    expect(tripListTitleKey('all')).toBe('list_title');
    expect(tripListTitleKey('')).toBe('list_title');
    expect(tripListTitleKey(undefined)).toBe('list_title');
    expect(tripListTitleKey('regatta')).toBe('list_title');
  });
});
