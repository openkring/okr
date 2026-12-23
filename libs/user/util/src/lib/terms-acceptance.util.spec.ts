import { describe, expect, it } from 'vitest';

import { acceptTermsPatch, needsTermsAcceptance } from './terms-acceptance.util';

describe('needsTermsAcceptance', () => {
  it('asks a user who never accepted, legacy docs included', () => {
    expect(needsTermsAcceptance({ termsAcceptedVersion: '' }, '2026-12')).toBe(true);
    expect(needsTermsAcceptance({} as { termsAcceptedVersion: string }, '2026-12')).toBe(true);
  });

  it('asks again after a new version', () => {
    expect(needsTermsAcceptance({ termsAcceptedVersion: '2026-12' }, '2027-03')).toBe(true);
  });

  it('is silent after acceptance or without a version', () => {
    expect(needsTermsAcceptance({ termsAcceptedVersion: '2026-12' }, '2026-12')).toBe(false);
    expect(needsTermsAcceptance({ termsAcceptedVersion: '' }, '')).toBe(false);
  });
});

describe('acceptTermsPatch', () => {
  it('records version and date', () => {
    expect(acceptTermsPatch('2026-12', '20261223')).toEqual({ termsAcceptedVersion: '2026-12', termsAcceptedAt: '20261223' });
  });
});
