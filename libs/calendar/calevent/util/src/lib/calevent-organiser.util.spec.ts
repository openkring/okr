import { describe, expect, it } from 'vitest';
import { AvatarInfo, CalEventModel } from '@okr/shared-models';

import {
  isOrganiserOnlyEdit, newOrganiserKeys, organiserChanged, organiserMessageDraft, organiserReminderDateOf, withOrganiserReminder,
} from './calevent-organiser.util';
import { getSeriesUpdateFields } from './calevent.util';

const person = (key: string, name1 = 'Anna', name2 = 'Muster'): AvatarInfo => ({ key, name1, name2, label: '', modelType: 'person' } as AvatarInfo);

function event(patch: Partial<CalEventModel> = {}): CalEventModel {
  return { ...new CalEventModel('scs'), okey: 'e1', name: 'Hüttendienst', startDate: '20261220', startTime: '10:00', ...patch };
}

describe('organiserReminderDateOf', () => {
  it('is the start date minus the days', () => {
    expect(organiserReminderDateOf('20261220', 3)).toBe('20261217');
  });
  it('crosses a month boundary', () => {
    expect(organiserReminderDateOf('20260102', 3)).toBe('20251230');
  });
  it('is empty without a reminder or a start date', () => {
    expect(organiserReminderDateOf('20261220', 0)).toBe('');
    expect(organiserReminderDateOf('20261220', undefined)).toBe('');
    expect(organiserReminderDateOf('', 3)).toBe('');
  });
});

describe('withOrganiserReminder', () => {
  const stored = event({ responsiblePersons: [person('p1')], organiserReminderDays: 3, organiserReminderDate: '20261217', organiserReminderSentAt: '20261217070000' });

  it('computes the reminder date', () => {
    expect(withOrganiserReminder(event({ organiserReminderDays: 2 })).organiserReminderDate).toBe('20261218');
  });
  it('keeps the sent marker when nothing relevant changed', () => {
    expect(withOrganiserReminder({ ...stored, name: 'Neu' }, stored).organiserReminderSentAt).toBe('20261217070000');
  });
  it('re-arms when the date moves', () => {
    const moved = withOrganiserReminder({ ...stored, startDate: '20261227' }, stored);
    expect(moved.organiserReminderDate).toBe('20261224');
    expect(moved.organiserReminderSentAt).toBe('');
  });
  it('re-arms when the days or the organiser change', () => {
    expect(withOrganiserReminder({ ...stored, organiserReminderDays: 5 }, stored).organiserReminderSentAt).toBe('');
    expect(withOrganiserReminder({ ...stored, responsiblePersons: [person('p2')] }, stored).organiserReminderSentAt).toBe('');
  });
  it('clears both fields when the reminder is switched off', () => {
    const off = withOrganiserReminder({ ...stored, organiserReminderDays: 0 }, stored);
    expect(off.organiserReminderDate).toBe('');
    expect(off.organiserReminderSentAt).toBe('');
  });
  it('treats a legacy event without the fields as no reminder', () => {
    const legacy = { ...event(), organiserReminderDays: undefined } as unknown as CalEventModel;
    expect(withOrganiserReminder(legacy).organiserReminderDate).toBe('');
  });
  it('stamps the editor when the organisers change', () => {
    expect(withOrganiserReminder({ ...stored, responsiblePersons: [person('p2')] }, stored, 'p1').organiserChangedBy).toBe('p1');
  });
  it('keeps the stored stamp when the organisers stay', () => {
    const prev = { ...stored, organiserChangedBy: 'p9' };
    expect(withOrganiserReminder({ ...prev, name: 'Neu' }, prev, 'p1').organiserChangedBy).toBe('p9');
    expect(withOrganiserReminder({ ...prev, responsiblePersons: [person('p1')] }, prev, 'p1').organiserChangedBy).toBe('p9');
  });
  it('does not stamp a new event or without an editor', () => {
    expect(withOrganiserReminder(event({ responsiblePersons: [person('p2')] }), undefined, 'p1').organiserChangedBy).toBe('');
    expect(withOrganiserReminder({ ...stored, responsiblePersons: [person('p2')] }, stored).organiserChangedBy).toBe('');
  });
});

describe('newOrganiserKeys', () => {
  it('lists only persons added by this save, without the editor', () => {
    const before = event({ responsiblePersons: [person('p1')] });
    const after = event({ responsiblePersons: [person('p1'), person('p2'), person('me')] });
    expect(newOrganiserKeys(before, after, 'me')).toEqual(['p2']);
  });
  it('lists everybody on a new event', () => {
    expect(newOrganiserKeys(undefined, event({ responsiblePersons: [person('p2')] }), 'me')).toEqual(['p2']);
  });
  it('is empty when an organiser is only removed', () => {
    expect(newOrganiserKeys(event({ responsiblePersons: [person('p1'), person('p2')] }), event({ responsiblePersons: [person('p1')] }), 'me')).toEqual([]);
  });
});

describe('organiserChanged', () => {
  it('ignores the order', () => {
    expect(organiserChanged(event({ responsiblePersons: [person('a'), person('b')] }), event({ responsiblePersons: [person('b'), person('a')] }))).toBe(false);
  });
});

describe('isOrganiserOnlyEdit', () => {
  const before = event({ responsiblePersons: [person('p1')], seriesId: 's1', periodicity: 'weekly' });

  it('is true for an organiser, flag or days change', () => {
    expect(isOrganiserOnlyEdit(before, { ...before, responsiblePersons: [person('p2')] })).toBe(true);
    expect(isOrganiserOnlyEdit(before, { ...before, showOrganiserOnSeries: true })).toBe(true);
    expect(isOrganiserOnlyEdit(before, { ...before, organiserReminderDays: 3, organiserReminderDate: '20261217' })).toBe(true);
  });
  it('is false when a shared field changed too', () => {
    expect(isOrganiserOnlyEdit(before, { ...before, responsiblePersons: [person('p2')], startTime: '11:00' })).toBe(false);
  });
  it('is false when nothing changed', () => {
    expect(isOrganiserOnlyEdit(before, { ...before })).toBe(false);
  });
});

describe('organiserMessageDraft', () => {
  it('fills name, event and dates', () => {
    expect(organiserMessageDraft('Hallo {firstName}: {name} am {dates}', 'Anna', 'Hüttendienst', ['Sa, 20.12.2026', 'Sa, 27.12.2026']))
      .toBe('Hallo Anna: Hüttendienst am Sa, 20.12.2026, Sa, 27.12.2026');
  });
});

describe('getSeriesUpdateFields — organiser fields', () => {
  const edited = event({ responsiblePersons: [person('p1')], showOrganiserOnSeries: true, organiserReminderDays: 2 });

  it('copies the flag and the days and computes the date per occurrence', () => {
    const fields = getSeriesUpdateFields(edited, '20261227', false);
    expect(fields['showOrganiserOnSeries']).toBe(true);
    expect(fields['organiserReminderDays']).toBe(2);
    expect(fields['organiserReminderDate']).toBe('20261225');
  });
  it('leaves the organiser alone unless asked to copy it', () => {
    expect('responsiblePersons' in getSeriesUpdateFields(edited, '20261227', false, false)).toBe(false);
    expect(getSeriesUpdateFields(edited, '20261227', false, true)['responsiblePersons']).toEqual([person('p1')]);
  });
});

describe('getSeriesUpdateFields organiserChangedBy', () => {
  const edited = event({ responsiblePersons: [person('p2')], organiserChangedBy: 'p1' });
  it('copies the stamp to a sibling whose organisers change', () => {
    const sibling = event({ okey: 'e2', responsiblePersons: [person('p1')] });
    expect(getSeriesUpdateFields(edited, '20261227', false, true, sibling)['organiserChangedBy']).toBe('p1');
  });
  it('leaves a sibling that already has the new organisers alone', () => {
    const sibling = event({ okey: 'e2', responsiblePersons: [person('p2')] });
    expect('organiserChangedBy' in getSeriesUpdateFields(edited, '20261227', false, true, sibling)).toBe(false);
  });
  it('does not stamp when this edit kept the organisers', () => {
    expect('organiserChangedBy' in getSeriesUpdateFields(edited, '20261227', false, false)).toBe(false);
  });
});
