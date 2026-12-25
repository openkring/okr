import { describe, expect, it, vi } from 'vitest';

import { changedSensitive, saveChangedSensitive, withChangedSensitive } from './changed-sensitive.util';

// the published example number and an invented one
const STORED = '7569217076985';
const TYPED = '756.1234.5678.97';
const LOADED = { ssn: STORED, dob: '19700101', dod: '' };

describe('changedSensitive', () => {
  it('sends nothing when nothing was changed, whatever the format of the AHV number', () => {
    expect(changedSensitive({ ssnId: STORED, dateOfBirth: '19700101', dateOfDeath: '' }, LOADED)).toEqual({});
    expect(changedSensitive({ ssnId: '756.9217.0769.85' }, LOADED)).toEqual({});
  });
  it('never erases a value that could not be loaded', () => {
    const empty = { ssnId: '', dateOfBirth: '', dateOfDeath: '' };
    for (const loaded of [{}, { ssn: '', dob: '', dod: '' }]) {
      expect(changedSensitive(empty, loaded)).toEqual({});
      expect(changedSensitive({ ...empty, ssnId: '756.' }, loaded)).toEqual({});
    }
  });
  it('sends nothing for fields the form never had', () => expect(changedSensitive({}, LOADED)).toEqual({}));
  it('erases a loaded value the user cleared', () => {
    expect(changedSensitive({ ssnId: '756.', dateOfBirth: '', dateOfDeath: '' }, { ...LOADED, dod: '20200101' })).toEqual({ ssn: '', dob: '', dod: '' });
  });
  it('sends only the changed channel', () => {
    expect(changedSensitive({ ssnId: STORED, dateOfBirth: '19710000', dateOfDeath: '' }, LOADED)).toEqual({ dob: '19710000' });
    expect(changedSensitive({ ssnId: TYPED, dateOfBirth: '19700101' }, LOADED)).toEqual({ ssn: '7561234567897' });
  });
  it('sends a value typed into a field that was empty or not loaded', () => {
    expect(changedSensitive({ ssnId: TYPED, dateOfDeath: '20200101' }, {})).toEqual({ ssn: '7561234567897', dod: '20200101' });
  });
  it('never erases because of an incomplete number', () => expect(changedSensitive({ ssnId: '756.1234.56' }, LOADED)).toEqual({}));
});

describe('withChangedSensitive', () => {
  it('keeps only the changed fields and leaves the original alone', () => {
    const form = { okey: 'p1', ssnId: STORED, dateOfBirth: '', dateOfDeath: '' };
    expect(withChangedSensitive(form, LOADED)).toEqual({ okey: 'p1', dateOfBirth: '' });
    expect(form).toEqual({ okey: 'p1', ssnId: STORED, dateOfBirth: '', dateOfDeath: '' });
  });
  it('carries no field at all when nothing could be loaded', () => {
    const payload = withChangedSensitive({ okey: 'p1', ssnId: '', dateOfBirth: '', dateOfDeath: '' }, {});
    expect(Object.keys(payload)).toEqual(['okey']);
  });
});

describe('saveChangedSensitive', () => {
  it('moves the baseline for exactly the channels that were written', async () => {
    const write = vi.fn(async (channel: string) => channel !== 'dob');
    const edited = { ssnId: TYPED, dateOfBirth: '', dateOfDeath: '20200101' };
    const first = await saveChangedSensitive(edited, LOADED, write);
    expect(first).toEqual({ isSaved: false, saved: { ssn: '7561234567897', dob: '19700101', dod: '20200101' } });
    write.mockClear();
    write.mockResolvedValue(true);
    expect(await saveChangedSensitive(edited, first.saved, write)).toEqual({ isSaved: true, saved: { ssn: '7561234567897', dob: '', dod: '20200101' } });
    expect(write.mock.calls).toEqual([['dob', '']]);
  });
  it('erases a value entered in an earlier save of the same form', async () => {
    const write = vi.fn(async () => true);
    const { saved } = await saveChangedSensitive({ dateOfBirth: '19700101' }, {}, write);
    await saveChangedSensitive({ dateOfBirth: '' }, saved, write);
    expect(write.mock.calls).toEqual([['dob', '19700101'], ['dob', '']]);
  });
  it('writes nothing when nothing was loaded and nothing typed', async () => {
    const write = vi.fn(async () => true);
    expect(await saveChangedSensitive({ ssnId: '', dateOfBirth: '', dateOfDeath: '' }, {}, write)).toEqual({ isSaved: true, saved: {} });
    expect(write).not.toHaveBeenCalled();
  });
});
