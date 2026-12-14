import { describe, expect, it } from 'vitest';

import { isReminderDue, madeLatestOrganiserChange, messageableRecipients, messageWithSender, reminderText, validateOrganiserMessageInput, ORGANISER_MESSAGE_MAX } from './organiser.logic';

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

describe('madeLatestOrganiserChange', () => {
  it('is true for the person in organiserChangedBy', () => {
    expect(madeLatestOrganiserChange({ organiserChangedBy: 'p1' }, 'p1')).toBe(true);
  });
  it('is false for anybody else, an empty key or a legacy event', () => {
    expect(madeLatestOrganiserChange({ organiserChangedBy: 'p1' }, 'p2')).toBe(false);
    expect(madeLatestOrganiserChange({ organiserChangedBy: '' }, '')).toBe(false);
    expect(madeLatestOrganiserChange({}, 'p1')).toBe(false);
    expect(madeLatestOrganiserChange(undefined, 'p1')).toBe(false);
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
  const today = '20261217';
  const ev = { startDate: '20261220', organiserReminderDays: 3, organiserReminderDate: today, organiserReminderSentAt: '', responsiblePersons: [{ key: 'a' }], state: 'definitive' };
  it('is due for an armed, unsent reminder with an organiser', () => expect(isReminderDue(ev, today)).toBe(true));
  it('distrusts a reminder date that does not follow from startDate and days', () => {
    expect(isReminderDue({ ...ev, startDate: '20270601' }, today)).toBe(false);
    expect(isReminderDue({ ...ev, organiserReminderDays: 31, startDate: '20270117' }, today)).toBe(false);
    expect(isReminderDue({ ...ev, organiserReminderDays: 2.5 }, today)).toBe(false);
    expect(isReminderDue(ev, '20261218')).toBe(false);
  });
  it('is not due once sent', () => expect(isReminderDue({ ...ev, organiserReminderSentAt: '20261213 07:00' }, today)).toBe(false));
  it('is not due when archived, cancelled, switched off, a poll column or without organiser', () => {
    expect(isReminderDue({ ...ev, isArchived: true }, today)).toBe(false);
    expect(isReminderDue({ ...ev, state: 'cancelled' }, today)).toBe(false);
    expect(isReminderDue({ ...ev, organiserReminderDays: 0 }, today)).toBe(false);
    expect(isReminderDue({ ...ev, columnLabel: 'Sa' }, today)).toBe(false);
    expect(isReminderDue({ ...ev, responsiblePersons: [] }, today)).toBe(false);
    expect(isReminderDue(undefined, today)).toBe(false);
  });
  it('treats a legacy event without the sent marker as unsent', () => {
    const legacy: Record<string, unknown> = { ...ev };
    delete legacy['organiserReminderSentAt'];
    expect(isReminderDue(legacy, today)).toBe(true);
  });
});

describe('reminderText', () => {
  it('names the date and the event', () => {
    expect(reminderText('Clubhausdienst', '20261220')).toBe('Erinnerung: du bist am 20.12.2026 für «Clubhausdienst» zuständig.');
  });
});

describe('messageWithSender', () => {
  it('names the sender above the text', () => {
    expect(messageWithSender('Anna Muster', 'Hallo')).toBe('Nachricht von Anna Muster:\n\nHallo');
    expect(messageWithSender('', 'Hallo')).toBe('Nachricht von einem Mitglied:\n\nHallo');
  });
});
