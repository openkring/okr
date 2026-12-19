import type { Roles } from '@okr/shared-models';
import { describe, expect, it } from 'vitest';

import { shouldBlockSignIn, type SignInBlockFacts } from './sign-in-block-rules';

const NOW = '2026-12-19T10:00:00.000Z';
const LATER = '2026-12-19T10:00:00.001Z';
const facts = (over: Partial<SignInBlockFacts> = {}): SignInBlockFacts => ({
  optedIn: true, roles: { admin: true }, country: 'BR', allowedCountries: ['CH', 'DE'], permits: [], now: NOW, ...over,
});

describe('shouldBlockSignIn', () => {
  it.each<[string, Partial<SignInBlockFacts>, boolean]>([
    ['an admin abroad', {}, true],
    ['a privileged user abroad', { roles: { privileged: true } }, true],
    ['a treasurer', { roles: { treasurer: true } }, false],
    ['nobody in particular', { roles: undefined }, false],
    ['a role that is not exactly true', { roles: { admin: 'true' } as unknown as Roles }, false],
    ['a tenant that has not opted in', { optedIn: false }, false],
    ['an unknown country', { country: '' }, false],
    ['an allowed country', { country: 'CH' }, false],
    ['a running permit for the country', { permits: [{ country: 'BR', until: LATER }] }, false],
    ['a permit that ends now', { permits: [{ country: 'BR', until: NOW }] }, true],
    ['a permit for another country', { permits: [{ country: 'US', until: LATER }] }, true],
  ])('%s', (_name, over, blocked) => {
    expect(shouldBlockSignIn(facts(over))).toBe(blocked);
  });
});
