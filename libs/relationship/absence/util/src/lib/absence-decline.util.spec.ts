import { describe, expect, it } from 'vitest';

import { Attendee, AvatarInfo, CalEventModel, InvitationModel } from '@okr/shared-models';

import { declineDateText, declineQueryStart, hasDeclined, planDeclines } from './absence-decline.util';

const FROM = '20270102';
const TO = '20270114';
const TODAY = '20270101';

const avatar = (key: string) => ({ key, name1: 'Anna', name2: 'Muster', modelType: 'person' }) as AvatarInfo;
const answer = (state: Attendee['state'], key = 'p1'): Attendee => ({ person: avatar(key), state });

function event(okey: string, startDate: string, fields: Partial<CalEventModel> = {}): CalEventModel {
  return { ...new CalEventModel('scs'), okey, name: okey, startDate, ...fields };
}

function invitation(caleventKey: string, fields: Partial<InvitationModel> = {}): InvitationModel {
  return { ...new InvitationModel('scs'), okey: `i-${caleventKey}`, caleventKey, inviteeKey: 'p1', ...fields };
}

/** The okeys of each group. */
function groups(events: CalEventModel[], invitations: InvitationModel[] = [], today = TODAY) {
  const plan = planDeclines(events, invitations, 'p1', FROM, TO, today);
  const okeys = (items: { event: CalEventModel }[]) => items.map((item) => item.event.okey);
  return { open: okeys(plan.open), locked: okeys(plan.locked), organising: okeys(plan.organising) };
}

const NONE = { open: [], locked: [], organising: [] };

describe('planDeclines', () => {
  it('declines accepted and unanswered events on the first and the last day', () => {
    const events = [event('a', FROM, { attendees: [answer('accepted')] }), event('b', TO, { attendees: [answer('invited')] })];
    expect(groups(events)).toEqual({ ...NONE, open: ['a', 'b'] });
  });

  it('takes an event with a pending invitation only, together with the invitation', () => {
    const pending = invitation('a');
    const plan = planDeclines([event('a', FROM)], [pending], 'p1', FROM, TO, TODAY);
    expect(plan.open).toEqual([{ event: expect.objectContaining({ okey: 'a' }), invitation: pending }]);
  });

  it('takes a pending invitation although the person has declined on the event', () => {
    expect(groups([event('a', FROM, { attendees: [answer('declined')] })], [invitation('a')]).open).toEqual(['a']);
  });

  it('lists an event with an answer and an invitation once, with the invitation', () => {
    const accepted = invitation('a', { state: 'accepted' });
    const plan = planDeclines([event('a', FROM, { attendees: [answer('accepted')] })], [accepted], 'p1', FROM, TO, TODAY);
    expect(plan.open).toHaveLength(1);
    expect(plan.open[0].invitation).toBe(accepted);
  });

  it('prefers the pending one of several invitations', () => {
    const plan = planDeclines([event('a', FROM)], [invitation('a', { okey: 'old', state: 'declined' }), invitation('a')], 'p1', FROM, TO, TODAY);
    expect(plan.open[0].invitation?.okey).toBe('i-a');
  });

  it('takes a multi-day event that began before the first day', () => {
    expect(groups([event('a', '20261230', { endDate: FROM, attendees: [answer('accepted')] })]).open).toEqual(['a']);
  });

  it.each<[string, CalEventModel, InvitationModel[]]>([
    ['starts after the last day', event('a', '20270115', { attendees: [answer('accepted')] }), []],
    ['ended before the first day', event('a', '20261230', { endDate: '20270101', attendees: [answer('accepted')] }), []],
    ['is already declined', event('a', FROM, { attendees: [answer('declined')] }), []],
    ['has no answer from the person', event('a', FROM, { attendees: [answer('accepted', 'p2')] }), []],
    ['is locked and has no answer from the person', event('a', FROM, { isLocked: true }), []],
    ['has an answered invitation only', event('a', FROM), [invitation('a', { state: 'accepted' })]],
    ['has a pending invitation of somebody else', event('a', FROM), [invitation('a', { inviteeKey: 'p2' })]],
    ['is a text column of a poll, whose date means nothing', event('a', FROM, { columnLabel: 'egal', attendees: [answer('invited')] }), []],
  ])('leaves out an event that %s', (_name, calevent, invitations) => {
    expect(groups([calevent], invitations)).toEqual(NONE);
  });

  it('keeps a locked event and an event with a locked invitation', () => {
    const events = [event('a', FROM, { isLocked: true, attendees: [answer('accepted')] }), event('b', FROM)];
    expect(groups(events, [invitation('b', { isLocked: true })])).toEqual({ ...NONE, locked: ['a', 'b'] });
  });

  it.each<[string, Partial<CalEventModel>]>([
    ['cancelled', { state: 'cancelled' }],
    ['imported', { externalUid: 'uid@example.ch' }],
    ['archived', { isArchived: true }],
  ])('ignores a %s event, also when it is locked or the person organises it', (_name, fields) => {
    const own = { ...fields, attendees: [answer('accepted')], responsiblePersons: [avatar('p1')] };
    expect(groups([event('a', FROM, own), event('b', FROM, { ...own, isLocked: true })])).toEqual(NONE);
  });

  it('ignores an event that ended before today, also when it is locked', () => {
    const own = { attendees: [answer('accepted')] };
    expect(groups([event('a', '20270103', own), event('b', '20270103', { ...own, isLocked: true }), event('c', '20270104', own)], [], '20270104'))
      .toEqual({ ...NONE, open: ['c'] });
  });

  it('lists what the person organises, and declines it only when they take part', () => {
    const organiser = { responsiblePersons: [avatar('p2'), avatar('p1')] };
    expect(groups([event('a', FROM, { ...organiser, attendees: [answer('accepted')] }), event('b', '20270103', organiser)]))
      .toEqual({ open: ['a'], locked: [], organising: ['a', 'b'] });
  });

  it('survives an event without any of the newer fields', () => {
    const legacy = { okey: 'a', name: 'a', startDate: FROM, tenants: ['scs'] } as unknown as CalEventModel;
    expect(groups([legacy])).toEqual(NONE);
    expect(groups([legacy], [invitation('a')]).open).toEqual(['a']);
  });

  it('compares person keys in lower case and finds nothing for an empty key', () => {
    const events = [event('a', FROM, { attendees: [answer('accepted', 'P1')] }), event('b', FROM, { attendees: [answer('accepted', '')] })];
    expect(groups(events).open).toEqual(['a']);
    expect(planDeclines(events, [invitation('a', { inviteeKey: '' })], '', FROM, TO, TODAY)).toEqual(NONE);
  });

  it('sorts every group by start', () => {
    const own = { attendees: [answer('accepted')], responsiblePersons: [avatar('p1')] };
    const events = [event('c', '20270105', own), event('b', '20270103', { ...own, startTime: '18:00' }), event('a', '20270103', { ...own, startTime: '08:00' })];
    expect(groups(events)).toEqual({ open: ['a', 'b', 'c'], locked: [], organising: ['a', 'b', 'c'] });
  });
});

describe('hasDeclined', () => {
  it('looks at the answer of this person only', () => {
    expect(hasDeclined(event('a', FROM, { attendees: [answer('accepted', 'p2'), answer('declined', 'P1')] }), 'p1')).toBe(true);
    expect(hasDeclined(event('a', FROM, { attendees: [answer('declined', 'p2'), answer('accepted')] }), 'p1')).toBe(false);
    expect(hasDeclined({ okey: 'a', startDate: FROM } as CalEventModel, 'p1')).toBe(false);
  });
});

describe('declineQueryStart', () => {
  it('goes 31 days back', () => {
    expect(declineQueryStart('20270102')).toBe('20261202');
  });
});

describe('declineDateText', () => {
  it('shows one day, or the first and the last', () => {
    expect(declineDateText(event('a', FROM))).toBe('02.01.2027');
    expect(declineDateText(event('a', '20261230', { endDate: FROM }))).toBe('30.12.2026 – 02.01.2027');
  });
});
