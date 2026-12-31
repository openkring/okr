import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@okr/shared-config', async () => {
  const { InjectionToken } = await import('@angular/core');
  return { ENV: new InjectionToken('ENV') };
});
vi.mock('@okr/shared-data-access', () => ({ FirestoreService: class FirestoreService {} }));
vi.mock('@okr/calendar-calevent-data-access', () => ({ CalEventService: class CalEventService {} }));
vi.mock('@okr/relationship-invitation-data-access', () => ({ InvitationService: class InvitationService {} }));

import { ENV } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { Attendee, AvatarInfo, CalEventModel, InvitationModel, UserModel } from '@okr/shared-models';
import { getSystemQuery } from '@okr/shared-util-core';

import { CalEventService } from '@okr/calendar-calevent-data-access';
import { DeclineItem } from '@okr/relationship-absence-util';
import { InvitationService } from '@okr/relationship-invitation-data-access';

import { AbsenceDeclineService } from './absence-decline.service';

const person = (key: string, label = '') => ({ key, name1: 'Anna', name2: 'Muster', modelType: 'person', type: '', subType: '', label }) as AvatarInfo;
const user = { personKey: 'p1', firstName: 'Anna', lastName: 'Muster' } as UserModel;

function event(okey: string, attendees: Attendee[] = [{ person: person('p1'), state: 'accepted' }]): CalEventModel {
  return { ...new CalEventModel('scs'), okey, name: okey, startDate: '20270103', attendees };
}

function invitation(caleventKey: string): InvitationModel {
  return { ...new InvitationModel('scs'), okey: `i-${caleventKey}`, caleventKey, inviteeKey: 'p1' };
}

const invited = (okey: string): DeclineItem => ({ event: event(okey, []), invitation: invitation(okey) });

/** Neither resolves nor rejects: a write without a connection. */
const hanging = () => new Promise<never>(() => undefined);

describe('AbsenceDeclineService', () => {
  const getDataFromServerStrict = vi.fn();
  const readOfInvitee = vi.fn();
  const respond = vi.fn();
  const answerAttendance = vi.fn();
  let service: AbsenceDeclineService;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2027, 0, 1, 12));
    getDataFromServerStrict.mockReset().mockResolvedValue([]);
    readOfInvitee.mockReset().mockResolvedValue([]);
    respond.mockReset().mockResolvedValue(true);
    answerAttendance.mockReset().mockResolvedValue({ attendees: [], waitlisted: false });
    TestBed.configureTestingModule({
      providers: [
        { provide: ENV, useValue: { tenantId: 'scs' } },
        { provide: FirestoreService, useValue: { getDataFromServerStrict } },
        { provide: InvitationService, useValue: { readOfInvitee, respond } },
        { provide: CalEventService, useValue: { answerAttendance } },
      ],
    });
    service = TestBed.inject(AbsenceDeclineService);
  });

  afterEach(() => vi.useRealTimers());

  describe('find', () => {
    it('asks the server for events from 31 days before until the last day', async () => {
      await service.find('p1', '20270102', '20270114');
      expect(getDataFromServerStrict).toHaveBeenCalledExactlyOnceWith('calevents', [
        ...getSystemQuery('scs'),
        { key: 'startDate', operator: '>=', value: '20261202' },
        { key: 'startDate', operator: '<=', value: '20270114' },
      ], 'startDate');
      expect(readOfInvitee).toHaveBeenCalledExactlyOnceWith('p1');
    });

    it('sorts the answers into the groups, as of today', async () => {
      const past = { ...event('past'), startDate: '20261231' };
      getDataFromServerStrict.mockResolvedValue([past, event('a'), event('b', []), { ...event('c'), isLocked: true }]);
      readOfInvitee.mockResolvedValue([invitation('b')]);
      const plan = await service.find('p1', '20261231', '20270114');
      expect(plan.open.map((i) => [i.event.okey, i.invitation?.okey])).toEqual([['a', undefined], ['b', 'i-b']]);
      expect(plan.locked.map((i) => i.event.okey)).toEqual(['c']);
    });

    it.each([['events', getDataFromServerStrict], ['invitations', readOfInvitee]])('throws when the %s cannot be read', async (_name, read) => {
      read.mockRejectedValue(new Error('unavailable'));
      await expect(service.find('p1', '20270102', '20270114')).rejects.toThrow('unavailable');
    });

    it.each([['events', getDataFromServerStrict], ['invitations', readOfInvitee]])('gives up after 15 seconds without the %s', async (_name, read) => {
      read.mockImplementation(hanging);
      const settled = vi.fn();
      const finding = service.find('p1', '20270102', '20270114').catch(settled);
      await vi.advanceTimersByTimeAsync(14_999);
      expect(settled).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await finding;
      expect(settled).toHaveBeenCalledExactlyOnceWith(expect.any(Error));
    });
  });

  describe('decline', () => {
    it('answers through the invitation when there is one, otherwise on the event', async () => {
      const i1 = invited('e1');
      const stored = person('p1', 'as stored');
      expect(await service.decline([i1, { event: event('e2', [{ person: stored, state: 'invited' }]) }], user)).toEqual([]);
      expect(respond).toHaveBeenCalledExactlyOnceWith(i1.invitation, 'declined', user, undefined, undefined, { silent: true });
      expect(respond.mock.calls[0][0]).not.toBe(i1.invitation);
      expect(answerAttendance).toHaveBeenCalledExactlyOnceWith('e2', stored, 'declined', { silent: true });
    });

    it('answers for the signed-in person only', async () => {
      const others = event('e1', [{ person: person('p2'), state: 'accepted' }]);
      await service.decline([{ event: others }], user);
      expect(answerAttendance.mock.calls[0][1]).toMatchObject({ key: 'p1' });
    });

    it('goes on after a failure and returns every failed item', async () => {
      const items = [invited('e1'), invited('e2'), invited('e3')];
      respond.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('unavailable')).mockResolvedValue(true);
      expect(await service.decline(items, user)).toEqual([items[0], items[1]]);
      expect(respond).toHaveBeenCalledTimes(3);
    });

    it('counts an event whose answer was not written as failed', async () => {
      const items = [{ event: event('e1') }, { event: event('e2') }];
      answerAttendance.mockResolvedValueOnce(undefined);
      expect(await service.decline(items, user)).toEqual([items[0]]);
    });

    it('never answers two events at the same time', async () => {
      let finish: (done: boolean) => void = () => undefined;
      respond.mockReturnValueOnce(new Promise<boolean>((resolve) => { finish = resolve; }));
      const declining = service.decline([invited('e1'), invited('e2')], user);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(respond).toHaveBeenCalledTimes(1);
      finish(true);
      await declining;
      expect(respond).toHaveBeenCalledTimes(2);
    });

    it('stops after 15 seconds without an answer and writes nothing more', async () => {
      const items = [invited('e1'), invited('e2'), invited('e3'), { event: event('e4') }];
      let finishLate: (done: boolean) => void = () => undefined;
      respond.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
        .mockReturnValueOnce(new Promise<boolean>((resolve) => { finishLate = resolve; }));
      const settled = vi.fn();
      const declining = service.decline(items, user).then(settled);
      await vi.advanceTimersByTimeAsync(14_999);
      expect(settled).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await declining;
      expect(settled).toHaveBeenCalledExactlyOnceWith([items[0], items[2], items[3]]);
      // the write arrives after all: still nothing further
      finishLate(true);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(respond).toHaveBeenCalledTimes(3);
      expect(answerAttendance).not.toHaveBeenCalled();
    });

    it('gives every event its own 15 seconds', async () => {
      const slow = () => new Promise<boolean>((resolve) => { setTimeout(() => resolve(true), 10_000); });
      respond.mockImplementation(slow);
      const declining = service.decline([invited('e1'), invited('e2'), invited('e3')], user);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(await declining).toEqual([]);
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});
