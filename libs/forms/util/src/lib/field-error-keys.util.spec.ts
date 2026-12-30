import { describe, expect, it } from 'vitest';
import { AnswerState, fieldErrorKeys } from './field-error-keys.util';

function state(kinds: string[], touched = true): AnswerState {
  return { invalid: () => kinds.length > 0, touched: () => touched, errors: () => kinds.map(kind => ({ kind })) };
}

describe('fieldErrorKeys', () => {
  it('returns nothing for an element without an answer: divider, label, paragraph (KRING-1M)', () => {
    expect(fieldErrorKeys(undefined)).toEqual([]);
  });

  it('returns nothing for a valid answer', () => {
    expect(fieldErrorKeys(state([]))).toEqual([]);
  });

  it('returns nothing until the user has touched the field', () => {
    expect(fieldErrorKeys(state(['required'], false))).toEqual([]);
  });

  it('maps a validator error to its validation text', () => {
    expect(fieldErrorKeys(state(['email']))).toEqual(['validEmailFormat']);
  });

  it('returns only the first error, in the order of the mapping', () => {
    expect(fieldErrorKeys(state(['maxlength', 'required']))).toEqual(['required']);
  });

  it('falls back to a general text for an unknown error', () => {
    expect(fieldErrorKeys(state(['somethingNew']))).toEqual(['invalidValue']);
  });
});
