import { buildICS, CalEventDoc } from './index';

const TRANSLITERATIONS: Record<string, string> = { ä: 'ae', ö: 'oe', ü: 'ue', ß: 'ss' };

/** File-name slug of an event name: lower-case ASCII, umlauts transliterated, max 60 chars. */
function slugify(name: string): string {
  const slug = (name ?? '')
    .toLowerCase()
    .replace(/[äöüß]/g, c => TRANSLITERATIONS[c])
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
  return slug || 'anlass';
}

/**
 * The event as an invitation shows it: online-meeting wording (mail line, ICS label, `LOCATION:Online`) only
 * when the tenant's video block is on (spec 1.191 §6). Mail attachment and `?format=ics` download both go
 * through here, so they stay the same file.
 */
export function gateOnlineMeeting(event: CalEventDoc, videoOn: boolean): CalEventDoc {
  return { ...event, isOnlineMeeting: event.isOnlineMeeting === true && videoOn };
}

/**
 * Personal single-event calendar file for one invitation. The personal link replaces the
 * in-app deep link; there is no ORGANIZER and no ATTENDEE, so no mail client treats the
 * file as a scheduling request.
 */
export function invitationIcs(event: CalEventDoc, personalUrl: string): { filename: string; content: string } {
  const label = event.isOnlineMeeting ? 'Teilnehmen und Video-Raum' : 'Antworten';
  return {
    filename: `${slugify(event.name)}.ics`,
    content: buildICS(event.name, [event], { personalLink: { url: personalUrl, label } }),
  };
}
