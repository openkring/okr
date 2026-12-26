// Pure parts of the calendar sync spike (1.244). Throwaway, deleted after the spike.
export const TIME_ZONE = 'Europe/Zurich';

export function eventBody(email, start) {
  const at = date => ({ dateTime: date.toISOString(), timeZone: TIME_ZONE });
  return {
    summary: 'Spike: Training',
    location: 'Bootshaus',
    start: at(start),
    end: at(new Date(start.getTime() + 60 * 60 * 1000)),
    attendees: [{ email, responseStatus: 'needsAction' }],
    extendedProperties: { private: { kringKey: 'spike1' } },
  };
}

/** A Kring-side update: attendees come from the event as just read, so answer and note survive. */
export function renamePatch(event) {
  return { summary: 'Spike: Training (geändert)', attendees: event.attendees ?? [] };
}

export function ownAnswer(event, email) {
  const own = (event.attendees ?? []).find(a => a.email?.toLowerCase() === email.toLowerCase());
  return { status: own?.responseStatus ?? 'missing', comment: own?.comment ?? '' };
}
