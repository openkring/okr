import { describe, expect, it } from 'vitest';

import { EMAIL_LENGTH } from '@okr/shared-constants';
import { ResponsibilityModel } from '@okr/shared-models';

import { responsibilityValidations } from './responsibility.validations';

const withEmail = (email: unknown): ResponsibilityModel =>
  ({ ...new ResponsibilityModel('scs'), email }) as unknown as ResponsibilityModel;

describe('responsibilityValidations – email', () => {
  it('accepts an empty email (optional)', () => {
    expect(responsibilityValidations(withEmail(''), 'scs').hasErrors('email')).toBe(false);
  });

  it('accepts a legacy doc without email', () => {
    expect(responsibilityValidations(withEmail(undefined), 'scs').hasErrors('email')).toBe(false);
  });

  it('accepts a club alias', () => {
    expect(responsibilityValidations(withEmail('praesident@seeclub.org'), 'scs').hasErrors('email')).toBe(false);
  });

  it('flags a malformed address', () => {
    expect(responsibilityValidations(withEmail('praesident'), 'scs').hasErrors('email')).toBe(true);
  });

  it('flags an address over the length cap', () => {
    expect(responsibilityValidations(withEmail('a'.repeat(EMAIL_LENGTH) + '@club.ch'), 'scs').hasErrors('email')).toBe(true);
  });
});

describe('responsibilityValidations – managed alias', () => {
  const managed = (email: string, hasManagedAlias = true): ResponsibilityModel =>
    ({ ...new ResponsibilityModel('scs'), email, hasManagedAlias }) as ResponsibilityModel;
  const errors = (m: ResponsibilityModel, taken: string[] = []) =>
    responsibilityValidations(m, 'scs', 'seeclub.ch', taken).getErrors('email');

  it('accepts an address on the club domain', () => {
    expect(errors(managed('praesident@seeclub.ch'))).toEqual([]);
  });

  it('flags another domain', () => {
    expect(errors(managed('praesident@gmail.com'))).toContain('@relationship/responsibility/feature.alias.error.domain');
  });

  it('flags an empty or invalid local part', () => {
    expect(errors(managed('@seeclub.ch'))).toContain('@relationship/responsibility/feature.alias.error.localPart');
    expect(errors(managed('Prä sident@seeclub.ch'))).toContain('@relationship/responsibility/feature.alias.error.localPart');
  });

  it('flags a reserved local part', () => {
    expect(errors(managed('info@seeclub.ch'))).toContain('@relationship/responsibility/feature.alias.error.reserved');
    expect(errors(managed('no.reply@seeclub.ch'))).toContain('@relationship/responsibility/feature.alias.error.reserved');
  });

  it('flags an address taken by another responsibility (case-insensitive)', () => {
    expect(errors(managed('kassier@seeclub.ch'), ['Kassier@seeclub.ch'])).toContain('@relationship/responsibility/feature.alias.error.taken');
  });

  it('runs none of these when the toggle is off', () => {
    expect(errors(managed('info@gmail.com', false), ['info@gmail.com'])).toEqual([]);
  });

  it('runs none of these without a club domain', () => {
    expect(responsibilityValidations(managed('info@gmail.com'), 'scs').getErrors('email')).toEqual([]);
  });
});
