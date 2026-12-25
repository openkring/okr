import { describe, expect, it } from 'vitest';

import { changedAhv } from './changed-ahv.util';

// the published example number and an invented one, both with a valid check digit
const STORED = '7569217076985';
const TYPED = '756.1234.5678.97';

describe('changedAhv', () => {
  it('leaves the number alone when the form never had the field', () => {
    expect(changedAhv(undefined, undefined)).toBeUndefined();
    expect(changedAhv(undefined, STORED)).toBeUndefined();
  });
  it('leaves an unchanged number alone, in either format', () => {
    expect(changedAhv(STORED, STORED)).toBeUndefined();
    expect(changedAhv('756.9217.0769.85', STORED)).toBeUndefined();
  });
  it('erases a loaded number that was cleared, also when the mask leaves its literals behind', () => {
    expect(changedAhv('', STORED)).toBe('');
    expect(changedAhv('756.', STORED)).toBe('');
  });
  it('sends a changed number in the electronic format', () => expect(changedAhv(TYPED, STORED)).toBe('7561234567897'));
  it('does not take a number that was not loaded for a cleared one', () => {
    for (const loaded of [undefined, '']) {
      expect(changedAhv('', loaded)).toBeUndefined();
      expect(changedAhv('756.', loaded)).toBeUndefined();
    }
  });
  it('sends a number typed where none was loaded', () => {
    expect(changedAhv(TYPED, undefined)).toBe('7561234567897');
    expect(changedAhv(TYPED, '')).toBe('7561234567897');
  });
  it('never erases because of an incomplete number', () => expect(changedAhv('756.1234.56', STORED)).toBeUndefined());
  it('erases or replaces a stored number that is not valid', () => {
    expect(changedAhv('', '7561')).toBe('');
    expect(changedAhv(TYPED, '7561')).toBe('7561234567897');
  });
});
