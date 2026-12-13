import { describe, expect, it } from 'vitest';

import { isReminderDue, messageableRecipients, reminderText, validateOrganiserMessageInput, ORGANISER_MESSAGE_MAX } from './organiser.logic';

describe('validateOrganiserMessageInput', () => {
  it('accepts and normalises a valid request', () => {
    expect(validateOrganiserMessageInput({ caleventKeys: ['e1', 'e1', 'e2'], personKeys: ['p1'], message: ' Hallo ' }))
      .toEqual({ caleventKeys: ['e1', 'e2'], personKeys: ['p1'], message: 'Hallo' });
  });
  it('refuses empty, oversized and path-like input', () => {
    expect(validateOrganiserMessageInput(undefined)).toBeUndefined();
    expect(validateOrganiserMessageInput({ caleventKeys: [], personKeys: ['p'], message: 'x' })).toBeUndefined();
    expect(validateOrganiserMessageInput({ caleventKeys: ['e'], personKeys: [], message: 'x' })).toBeUndefined();
    expect(validateOrganiserMessageInput({ caleventKeys: ['e'], personKeys: ['p'], message: '   ' })).toBeUndefined();
    expect(validateOrganiserMessageInput({ caleventKeys: ['e'], personKeys: ['p'], message: 'x'.repeat(ORGANISER_MESSAGE_MAX + 1) })).toBeUndefined();
    expect(validateOrganiserMessageInput({ caleventKeys: ['a/b'], personKeys: ['p'], message: 'x' })).toBeUndefined();
    expect(validateOrganiserMessageInput({ caleventKeys: ['e'], personKeys: Array.from({ length: 11 }, (_, i) => `p${i}`), message: 'x' })).toBeUndefined();
    expect(validateOrganiserMessageInput({ caleventKeys: Array.from({ length: 101 }, (_, i) => `e${i}`), personKeys: ['p'], message: 'x' })).toBeUndefined();
  });
});

describe('messageableRecipients', () => {
  it('keeps only organisers of the named events', () => {
    const events = [{ responsiblePersons: [{ key: 'a' }] }, { responsiblePersons: [{ key: 'b' }] }];
    expect(messageableRecipients(events, ['a', 'b', 'x'])).toEqual(['a', 'b']);
    expect(messageableRecipients([], ['a'])).toEqual([]);
  });
});

describe('isReminderDue', () => {
  const ev = { organiserReminderDays: 3, organiserReminderSentAt: '', responsiblePersons: [{ key: 'a' }], state: 'definitive' };
  it('is due for an armed, unsent reminder with an organiser', () => expect(isReminderDue(ev)).toBe(true));
  it('is not due once sent', () => expect(isReminderDue({ ...ev, organiserReminderSentAt: '20261213 07:00' })).toBe(false));
  it('is not due when archived, cancelled, switched off, a poll column or without organiser', () => {
    expect(isReminderDue({ ...ev, isArchived: true })).toBe(false);
    expect(isReminderDue({ ...ev, state: 'cancelled' })).toBe(false);
    expect(isReminderDue({ ...ev, organiserReminderDays: 0 })).toBe(false);
    expect(isReminderDue({ ...ev, columnLabel: 'Sa' })).toBe(false);
    expect(isReminderDue({ ...ev, responsiblePersons: [] })).toBe(false);
    expect(isReminderDue(undefined)).toBe(false);
  });
  it('treats a legacy event without the sent marker as unsent', () => {
    const legacy: Record<string, unknown> = { ...ev };
    delete legacy['organiserReminderSentAt'];
    expect(isReminderDue(legacy)).toBe(true);
  });
});

describe('reminderText', () => {
  it('names the date and the event', () => {
    expect(reminderText('Clubhausdienst', '20261220')).toBe('Erinnerung: du bist am 20.12.2026 für «Clubhausdienst» zuständig.');
  });
});
