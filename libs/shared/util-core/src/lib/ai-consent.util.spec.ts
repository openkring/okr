import { describe, expect, it } from 'vitest';
import { UserModel } from '@okr/shared-models';
import { aiConsentPatch, hasAiConsent, needsAiConsent } from './ai-consent.util';

const V = '2026-12';

describe('AI consent', () => {
  it.each([
    ['granted', { aiConsent: 'granted', aiConsentVersion: V }, true, false],
    ['declined', { aiConsent: 'declined', aiConsentVersion: V }, false, false],
    ['granted for an older version', { aiConsent: 'granted', aiConsentVersion: '2025-01' }, false, true],
    ['declined for an older version', { aiConsent: 'declined', aiConsentVersion: '2025-01' }, false, true],
    ['a new user', new UserModel('scs'), false, true],
    ['a legacy document', {}, false, true],
    ['no user', undefined, false, true],
  ] as const)('%s', (_name, user, granted, asks) => {
    expect(hasAiConsent(user, V)).toBe(granted);
    expect(needsAiConsent(user, V)).toBe(asks);
  });

  it('never permits an empty version', () => {
    expect(hasAiConsent({ aiConsent: 'granted', aiConsentVersion: '' }, '')).toBe(false);
  });

  it('writes exactly the three fields', () => {
    expect(aiConsentPatch('declined', V, '20261228')).toEqual({ aiConsent: 'declined', aiConsentVersion: V, aiConsentAt: '20261228' });
  });
});
