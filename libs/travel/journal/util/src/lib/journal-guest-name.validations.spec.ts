import { describe, expect, it } from 'vitest';
import { SHORT_NAME_LENGTH } from '@okr/shared-constants';

import { journalGuestNameSuite } from './journal-guest-name.validations';

describe('journalGuestNameSuite', () => {
  const valid = { email: 'anna@example.ch', firstName: 'Anna', lastName: 'Muster' };

  it('a first and a last name are valid', () => {
    expect(journalGuestNameSuite(valid).isValid()).toBe(true);
  });

  it('refuses an empty, malformed or too long email', () => {
    for (const email of ['', 'anna', 'anna@example', 'an na@example.ch', `${'x'.repeat(100)}@example.ch`]) {
      expect(journalGuestNameSuite({ ...valid, email }).hasErrors('email')).toBe(true);
    }
  });

  it('refuses an empty first or last name', () => {
    expect(journalGuestNameSuite({ ...valid, firstName: '' }).hasErrors('firstName')).toBe(true);
    expect(journalGuestNameSuite({ ...valid, lastName: '' }).hasErrors('lastName')).toBe(true);
  });

  it('refuses a name over SHORT_NAME_LENGTH', () => {
    const long = 'x'.repeat(SHORT_NAME_LENGTH + 1);
    expect(journalGuestNameSuite({ ...valid, firstName: long }).hasErrors('firstName')).toBe(true);
    expect(journalGuestNameSuite({ ...valid, lastName: long }).hasErrors('lastName')).toBe(true);
    expect(journalGuestNameSuite({ ...valid, firstName: 'x'.repeat(SHORT_NAME_LENGTH) }).hasErrors('firstName')).toBe(false);
  });
});
