import { describe, expect, it } from 'vitest';

import { GUEST_MARKS_MAX, guestBadgeOf, guestMarksOf } from './journal-guest-badge.util';

const footprint = (key: string, date: string, time = '', mark: string | undefined = `m-${key}`) => ({ key, date, time, mark });

describe('guestMarksOf', () => {
  it('sends the mark of every footprint', () => {
    expect(guestMarksOf([footprint('a', '20270110'), footprint('b', '20270111')])).toEqual({ a: 'm-a', b: 'm-b' });
  });

  it('sends no marks when the server gave none', () => {
    expect(guestMarksOf([{ key: 'a', date: '20270110', time: '' }])).toBeUndefined();
  });

  it('sends empty marks for a journal without footprints: the first ones are new on the next visit', () => {
    expect(guestMarksOf([])).toEqual({});
  });

  it('leaves out a footprint without a mark', () => {
    expect(guestMarksOf([footprint('a', '20270110'), { key: 'b', date: '20270111', time: '' }])).toEqual({ a: 'm-a' });
  });

  it('keeps the newest by date and time when there are too many', () => {
    const many = Array.from({ length: GUEST_MARKS_MAX }, (_, i) => footprint(`f${i}`, '20270110', '1200'));
    const marks = guestMarksOf([footprint('old', '20270110', '0800'), ...many.slice(1), footprint('new', '20270111', '0700'), footprint('older', '20261231')]);
    expect(Object.keys(marks ?? {})).toHaveLength(GUEST_MARKS_MAX);
    expect(marks).toHaveProperty('new');
    expect(marks).not.toHaveProperty('old');
    expect(marks).not.toHaveProperty('older');
  });
});

describe('guestBadgeOf', () => {
  it('names a footprint new, changed or neither', () => {
    const changes = { new: ['a'], changed: ['b'] };
    expect(guestBadgeOf(changes, 'a')).toBe('new');
    expect(guestBadgeOf(changes, 'b')).toBe('changed');
    expect(guestBadgeOf(changes, 'c')).toBeUndefined();
  });
});
