import { describe, expect, it } from 'vitest';
import { CalEventModel, CommentModel } from '@okr/shared-models';

import { contentHash, googleEventId, toGcalEvent } from './map.logic';

const APP = 'https://app.example.ch';
const person = (name1: string, name2: string) => ({ key: name1, name1, name2, label: '', modelType: 'person' as const, type: '', subType: '' });

const event = (patch: Partial<CalEventModel> = {}): CalEventModel => ({
  ...new CalEventModel('t1'), okey: 'e1', name: 'Training', startDate: '20270105', startTime: '18:30', durationMinutes: 90, ...patch,
});

const comment = (n: number, patch: Partial<CommentModel> = {}): CommentModel => ({
  ...new CommentModel(), okey: `k${n}`, authorName: `Autor${n}`, description: `Text${n}`,
  creationDateTime: `202701${String(n).padStart(2, '0')}120000`, ...patch,
});

describe('toGcalEvent times', () => {
  it('writes a timed event in Zurich wall-clock time', () => {
    const g = toGcalEvent(event(), [], APP);
    expect(g.start).toEqual({ dateTime: '2027-01-05T18:30:00', timeZone: 'Europe/Zurich' });
    expect(g.end).toEqual({ dateTime: '2027-01-05T20:00:00', timeZone: 'Europe/Zurich' });
  });

  it('ends on the next day when it runs past midnight', () => {
    const g = toGcalEvent(event({ startTime: '23:00', durationMinutes: 120 }), [], APP);
    expect(g.end.dateTime).toBe('2027-01-06T01:00:00');
  });

  it('writes a multi-day full-day event with an exclusive end', () => {
    const g = toGcalEvent(event({ fullDay: true, startDate: '20270110', endDate: '20270112' }), [], APP);
    expect(g.start).toEqual({ date: '2027-01-10' });
    expect(g.end).toEqual({ date: '2027-01-13' });
  });

  it('ends a full-day event without endDate on the next day', () => {
    const g = toGcalEvent(event({ fullDay: true, startDate: '20270131', endDate: '' }), [], APP);
    expect(g.end).toEqual({ date: '2027-02-01' });
  });

  it('treats an empty start time as all-day', () => {
    const g = toGcalEvent(event({ startTime: '' }), [], APP);
    expect(g.start).toEqual({ date: '2027-01-05' });
    expect(g.end).toEqual({ date: '2027-01-06' });
  });
});

describe('toGcalEvent content', () => {
  it('prefixes a cancelled event', () => {
    expect(toGcalEvent(event({ state: 'cancelled' }), [], APP).summary).toBe('Abgesagt: Training');
  });

  it('carries key and location and no attendees', () => {
    const g = toGcalEvent(event({
      locations: [{ ...person('', ''), modelType: 'location', label: 'Bootshaus' }],
      attendees: [{ person: person('Eva', 'Ott'), state: 'accepted' }],
    }), [], APP);
    expect(g.location).toBe('Bootshaus');
    expect(g.status).toBe('confirmed');
    expect(g.extendedProperties.private.kringKey).toBe('e1');
    expect(g).not.toHaveProperty('attendees');
  });

  it('builds the description in order', () => {
    const d = toGcalEvent(event({
      description: 'Agenda', responsiblePersons: [person('Anna', 'Muster'), person('Beat', 'Keller')],
      maxAttendees: 1, attendees: [{ person: person('Eva', 'Ott'), state: 'accepted' }],
    }), [comment(1)], APP).description;
    expect(d).toBe([
      'Agenda',
      'Organisation: Anna Muster, Beat Keller',
      `Im App öffnen: ${APP}/calevent/my/c-calevents?event=e1`,
      'Warteliste: der Anlass ist voll.',
      'Kommentare\nAutor1: Text1',
    ].join('\n\n'));
  });

  it('mentions no waiting list below the cap and no link without an app url', () => {
    const d = toGcalEvent(event({ maxAttendees: 2, attendees: [{ person: person('Eva', 'Ott'), state: 'accepted' }] }), [], '').description;
    expect(d).toBe('');
  });

  it('lists the 10 newest comments, cut, marked and without archived ones', () => {
    const comments = Array.from({ length: 12 }, (_, i) => comment(i + 1));
    comments.push(comment(20, { isArchived: true }));
    comments.push(comment(13, { description: 'x'.repeat(300), attachmentKeys: ['doc'] }));
    const lines = toGcalEvent(event(), comments, '').description.split('\n');
    expect(lines[0]).toBe('Kommentare');
    expect(lines).toHaveLength(11);
    expect(lines[1]).toBe(`Autor13: ${'x'.repeat(199)}… (Anhang: siehe App)`);
    expect(lines[2]).toBe('Autor12: Text12');
    expect(lines[10]).toBe('Autor4: Text4');
    expect(lines.join('\n')).not.toContain('Autor20');
  });

  it('writes no angle brackets into the HTML description', () => {
    const d = toGcalEvent(event({
      description: 'a <b>fett</b>', responsiblePersons: [person('<i>', 'Ott')],
    }), [comment(1, { authorName: '<Eva>', description: '<a href="x">klick</a>' })], '').description;
    expect(d).not.toMatch(/[<>]/);
    expect(d).toBe('a ‹b›fett‹/b›\n\nOrganisation: ‹i› Ott\n\nKommentare\n‹Eva›: ‹a href="x"›klick‹/a›');
  });

  it('prints a comment without an author name as text only', () => {
    const anonymous = comment(1, { authorName: undefined as unknown as string });
    expect(toGcalEvent(event(), [anonymous, comment(2, { authorName: '' })], '').description).toBe('Kommentare\nText2\nText1');
  });

  it('accepts a comment without a creation time', () => {
    const undated = comment(1, { creationDateTime: undefined as unknown as string });
    expect(toGcalEvent(event(), [undated, comment(2), { ...undated, description: 'x' }], '').description).toContain('Text2');
  });

  it('accepts a comment written before attachments existed', () => {
    const legacy = comment(1, { attachmentKeys: undefined as unknown as string[] });
    expect(toGcalEvent(event(), [legacy], '').description).toBe('Kommentare\nAutor1: Text1');
  });
});

describe('ids', () => {
  it('derives a stable Google event id', () => {
    expect(googleEventId('e1')).toMatch(/^[0-9a-f]{40}$/);
    expect(googleEventId('e1')).toBe(googleEventId('e1'));
    expect(googleEventId('e1')).not.toBe(googleEventId('e2'));
  });

  it('changes the content hash when a comment is added', () => {
    const before = contentHash(toGcalEvent(event(), [], APP));
    expect(contentHash(toGcalEvent(event(), [], APP))).toBe(before);
    expect(contentHash(toGcalEvent(event(), [comment(1)], APP))).not.toBe(before);
  });
});
