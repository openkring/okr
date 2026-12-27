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

  it('refuses a name a mail program would turn into a link, for both names', () => {
    for (const name of ['example.com', 'www.a.example', 'https://x', 'a@b', '079 123', '...']) {
      expect(journalGuestNameSuite({ ...valid, firstName: name }).hasErrors('firstName')).toBe(true);
      expect(journalGuestNameSuite({ ...valid, lastName: name }).hasErrors('lastName')).toBe(true);
    }
  });

  it('accepts the usual marks of names', () => {
    for (const name of ['J.-P.', "O'Neil", 'D’Angelo', 'Zoë', 'von der Mühll', 'Anna & Peter', 'Meier (Bern)', '李']) {
      expect(journalGuestNameSuite({ ...valid, firstName: name, lastName: name }).isValid()).toBe(true);
    }
  });

  it('refuses a name over SHORT_NAME_LENGTH', () => {
    const long = 'x'.repeat(SHORT_NAME_LENGTH + 1);
    expect(journalGuestNameSuite({ ...valid, firstName: long }).hasErrors('firstName')).toBe(true);
    expect(journalGuestNameSuite({ ...valid, lastName: long }).hasErrors('lastName')).toBe(true);
    expect(journalGuestNameSuite({ ...valid, firstName: 'x'.repeat(SHORT_NAME_LENGTH) }).hasErrors('firstName')).toBe(false);
  });
});
