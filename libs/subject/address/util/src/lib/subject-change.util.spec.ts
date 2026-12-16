import { describe, expect, it } from 'vitest';
import { applySubjectChange, joinSubjectChanges } from './subject-change.util';

describe('applySubjectChange', () => {
  const change = { notesBefore: 'Alt', notes: 'Alt\n\nAus der Website', dateOfBirth: '19700101' };

  it('takes over the saved notes and date', () => {
    expect(applySubjectChange({ name: 'x', notes: 'Alt', dateOfBirth: '' }, change))
      .toEqual({ name: 'x', notes: 'Alt\n\nAus der Website', dateOfBirth: '19700101' });
  });

  it('keeps what the user has typed and adds the summary to it', () => {
    expect(applySubjectChange({ notes: 'Alt und neu', dateOfBirth: '19800101' }, change))
      .toEqual({ notes: 'Alt und neu\n\nAus der Website', dateOfBirth: '19800101' });
  });

  it('has no further effect the second time', () => {
    const typed = applySubjectChange({ notes: 'Alt und neu' }, change);
    expect(applySubjectChange(typed, change)).toEqual(typed);
    const untouched = applySubjectChange({ notes: 'Alt' }, change);
    expect(applySubjectChange(untouched, change)).toEqual(untouched);
  });

  it('replaces an earlier summary inside notes the user has edited', () => {
    const replaced = { notesBefore: 'Alt\n\nQuelle: a, 1.1.\nVorher\nEnde', notes: 'Alt\n\nQuelle: a, 2.1.\nNachher\nEnde' };
    const typed = applySubjectChange({ notes: 'Alt, getippt\n\nQuelle: a, 1.1.\nVorher\nEnde' }, replaced);
    expect(typed.notes).toBe('Alt, getippt\n\nQuelle: a, 2.1.\nNachher\nEnde');
    expect(applySubjectChange(typed, replaced)).toEqual(typed);
  });

  it('adds the new summary when the user has removed the earlier one', () => {
    expect(applySubjectChange({ notes: 'getippt' }, { notesBefore: 'Block 1', notes: 'Block 2' }).notes).toBe('getippt\n\nBlock 2');
    expect(applySubjectChange({ notes: 'getippt' }, { notesBefore: '', notes: 'Block 2' }).notes).toBe('getippt\n\nBlock 2');
  });

  it('starts from empty notes and leaves the rest alone', () => {
    expect(applySubjectChange({ notes: undefined }, { notesBefore: '', notes: 'Neu' }).notes).toBe('Neu');
    expect(applySubjectChange({ notes: 'a' }, {})).toEqual({ notes: 'a' });
  });
});

describe('joinSubjectChanges', () => {
  it('leads from the oldest notes to the newest', () => {
    const joined = joinSubjectChanges({ notesBefore: 'A', notes: 'A1', dateOfBirth: '19700101' }, { notesBefore: 'A1', notes: 'A2' });
    expect(joined).toEqual({ notesBefore: 'A', notes: 'A2', dateOfBirth: '19700101' });
    expect(applySubjectChange({ notes: 'A', dateOfBirth: '' }, joined)).toEqual({ notes: 'A2', dateOfBirth: '19700101' });
  });

  it('works when only one of them touched the notes, or none', () => {
    expect(joinSubjectChanges({}, { notesBefore: '', notes: 'x' })).toEqual({ notesBefore: '', notes: 'x' });
    expect(joinSubjectChanges({ notesBefore: '', notes: 'x' }, {})).toEqual({ notesBefore: '', notes: 'x' });
    expect(joinSubjectChanges({}, {})).toEqual({});
  });
});
