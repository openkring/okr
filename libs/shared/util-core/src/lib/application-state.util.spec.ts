import { describe, expect, it } from 'vitest';

import { isActiveApplicationState, isClosedApplicationState, normalizeApplicationState, stateAfterCourseAnswer } from './application-state.util';

describe('normalizeApplicationState', () => {
  it('keeps the current states', () => {
    for (const s of ['open', 'waitlist', 'invited', 'inCourse', 'admitted', 'closed.aborted', 'closed.declined']) {
      expect(normalizeApplicationState(s)).toBe(s);
    }
  });
  it('maps the legacy states', () => {
    expect(normalizeApplicationState('applied')).toBe('open');
    expect(normalizeApplicationState('reviewing')).toBe('open');
    expect(normalizeApplicationState('closed.approved')).toBe('admitted');
    expect(normalizeApplicationState('closed.denied')).toBe('closed.aborted');
    expect(normalizeApplicationState('closed.cancelled')).toBe('closed.declined');
  });
  it('takes the course answer of a legacy open application into account', () => {
    expect(normalizeApplicationState('applied', 'registered')).toBe('open');
    expect(normalizeApplicationState('reviewing', 'invited')).toBe('invited');
    expect(normalizeApplicationState('applied', 'accepted')).toBe('inCourse');
    expect(normalizeApplicationState('applied', 'declined')).toBe('waitlist');
    expect(normalizeApplicationState('closed.approved', 'accepted')).toBe('admitted');
    expect(normalizeApplicationState('waitlist', 'accepted')).toBe('waitlist');
  });
  it('reads a missing or unknown state as open', () => {
    expect(normalizeApplicationState(undefined)).toBe('open');
    expect(normalizeApplicationState('')).toBe('open');
    expect(normalizeApplicationState('bogus')).toBe('open');
  });
});

describe('isClosedApplicationState / isActiveApplicationState', () => {
  it('tells ended, admitted and active apart', () => {
    expect(isClosedApplicationState('closed.aborted')).toBe(true);
    expect(isClosedApplicationState('closed.denied')).toBe(true);
    expect(isClosedApplicationState('admitted')).toBe(false);
    expect(isActiveApplicationState('admitted')).toBe(false);
    expect(isActiveApplicationState('closed.approved')).toBe(false);
    expect(isActiveApplicationState('reviewing')).toBe(true);
    expect(isActiveApplicationState('inCourse')).toBe(true);
  });
});

describe('stateAfterCourseAnswer', () => {
  it('moves an active application with the answer', () => {
    expect(stateAfterCourseAnswer('invited', 'accepted')).toBe('inCourse');
    expect(stateAfterCourseAnswer('applied', 'accepted')).toBe('inCourse');
    expect(stateAfterCourseAnswer('inCourse', 'declined')).toBe('waitlist');
  });
  it('leaves an admitted or ended application alone', () => {
    expect(stateAfterCourseAnswer('admitted', 'declined')).toBe('admitted');
    expect(stateAfterCourseAnswer('closed.declined', 'accepted')).toBe('closed.declined');
  });
});
