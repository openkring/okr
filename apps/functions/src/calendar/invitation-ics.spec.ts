import { describe, expect, it } from 'vitest';
import { toCalEventDoc } from './index';
import { invitationIcs } from './invitation-ics';

const base = toCalEventDoc('ev1', {
  name: 'Regatta',
  startDate: '20260813',
  startTime: '18:00',
  durationMinutes: 90,
  description: 'Treffpunkt Steg',
});
const URL = 'https://app.example.ch/s/abc';
const unfold = (s: string): string => s.replace(/\r\n /g, '');
const stripStamp = (s: string): string => s.replace(/DTSTAMP:\S+/, 'DTSTAMP:X');

describe('invitationIcs', () => {
  it('builds an ordinary timed event', () => {
    const { filename, content } = invitationIcs(base, URL);
    const ics = unfold(content);
    expect(filename).toBe('regatta.ics');
    expect(ics).toContain('METHOD:PUBLISH');
    expect(ics).toContain('UID:ev1@bkaiser.ch');
    expect(ics).toContain('DTSTART;TZID=Europe/Zurich:20260813T180000');
    expect(ics).toContain(`URL:${URL}`);
    expect(ics).toContain(`DESCRIPTION:Treffpunkt Steg\\n\\nAntworten: ${URL}\r\n`);
    expect(ics).not.toContain('ORGANIZER');
    expect(ics).not.toContain('ATTENDEE');
    expect(ics).not.toContain('LOCATION');
  });

  it('labels an online meeting and defaults the location to Online', () => {
    const { content } = invitationIcs({ ...base, isOnlineMeeting: true, url: 'https://other.example' }, URL);
    const ics = unfold(content);
    expect(ics).toContain(`Teilnehmen und Video-Raum: ${URL}\r\n`);
    expect(ics).toContain('LOCATION:Online');
    expect(ics).toContain(`URL:${URL}`);
    expect(ics).not.toContain('URL:https://other.example');
  });

  it('builds an all-day event with an exclusive end', () => {
    const { content } = invitationIcs({ ...base, fullDay: true }, URL);
    expect(content).toContain('DTSTART;VALUE=DATE:20260813');
    expect(content).toContain('DTEND;VALUE=DATE:20260814');
  });

  it('slugs the file name and falls back to anlass.ics', () => {
    expect(invitationIcs({ ...base, name: 'Frühlings-Ausfahrt: Größe & Spaß!' }, URL).filename).toBe(
      'fruehlings-ausfahrt-groesse-spass.ics'
    );
    expect(invitationIcs({ ...base, name: '***' }, URL).filename).toBe('anlass.ics');
    expect(invitationIcs({ ...base, name: '' }, URL).filename).toBe('anlass.ics');
    expect(invitationIcs({ ...base, name: 'a'.repeat(100) }, URL).filename).toBe(`${'a'.repeat(60)}.ics`);
  });

  it('is deterministic apart from DTSTAMP', () => {
    expect(stripStamp(invitationIcs(base, URL).content)).toBe(stripStamp(invitationIcs(base, URL).content));
  });
});

describe('toCalEventDoc', () => {
  it('maps a full document through', () => {
    const doc = toCalEventDoc('k', {
      name: 'N', description: 'D', startDate: '20260101', startTime: '10:00', fullDay: true,
      durationMinutes: 30, endDate: '20260102', periodicity: 'weekly', repeatUntilDate: '20261231',
      locations: [{ name: 'Steg' }], url: 'u', isArchived: true, calendars: ['c'], tenants: ['t'],
      seriesId: 's', state: 'definitive', columnLabel: 'x', isOnlineMeeting: true,
    });
    expect(doc).toMatchObject({
      okey: 'k', name: 'N', fullDay: true, durationMinutes: 30, calendars: ['c'], tenants: ['t'],
      isArchived: true, state: 'definitive', isOnlineMeeting: true, url: 'u',
    });
    expect(doc.locations).toEqual([{ name: 'Steg' }]);
  });

  it('yields safe defaults for an empty object', () => {
    const doc = toCalEventDoc('k', {});
    expect(doc).toMatchObject({
      okey: 'k', name: '', description: '', startDate: '', fullDay: false, durationMinutes: 0,
      calendars: [], tenants: [], locations: [], isArchived: false, isOnlineMeeting: false, url: '',
    });
  });
});
