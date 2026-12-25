import { describe, expect, it, vi } from 'vitest';

import { changedAhv, saveAhv } from './changed-ahv.util';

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

// each step is one press of «Speichern»; the user write that follows may fail without any effect on these steps
describe('saveAhv', () => {
  const vault = () => vi.fn<(ssn: string) => Promise<boolean>>().mockResolvedValue(true);

  it('erases a number that was stored by an earlier save', async () => {
    const write = vault();
    const first = await saveAhv(TYPED, '', write);
    expect(first).toEqual({ isSaved: true, savedAhv: '7561234567897' });
    await saveAhv('756.', first.savedAhv, write);
    expect(write.mock.calls).toEqual([['7561234567897'], ['']]);
  });
  it('stores the same number again after it was erased', async () => {
    const write = vault();
    const first = await saveAhv('', STORED, write);
    expect(first).toEqual({ isSaved: true, savedAhv: '' });
    await saveAhv('756.9217.0769.85', first.savedAhv, write);
    expect(write.mock.calls).toEqual([[''], [STORED]]);
  });
  it('writes the first number again after another one was saved', async () => {
    const write = vault();
    const first = await saveAhv(TYPED, STORED, write);
    await saveAhv(STORED, first.savedAhv, write);
    expect(write.mock.calls).toEqual([['7561234567897'], [STORED]]);
  });
  it('sends the change again after a failed write', async () => {
    const write = vault().mockResolvedValueOnce(false);
    const first = await saveAhv(TYPED, STORED, write);
    expect(first).toEqual({ isSaved: false, savedAhv: STORED });
    expect(await saveAhv(TYPED, first.savedAhv, write)).toEqual({ isSaved: true, savedAhv: '7561234567897' });
    expect(write).toHaveBeenCalledTimes(2);
  });
  it('writes nothing without a change and keeps the baseline', async () => {
    const write = vault();
    expect(await saveAhv('756.', undefined, write)).toEqual({ isSaved: true, savedAhv: undefined });
    expect(await saveAhv('756.1234.56', STORED, write)).toEqual({ isSaved: true, savedAhv: STORED });
    expect(write).not.toHaveBeenCalled();
  });
});
