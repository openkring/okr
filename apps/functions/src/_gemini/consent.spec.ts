import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AI_CONSENT_VERSION } from '@okr/shared-constants';

const get = vi.fn();
const doc = vi.fn((_uid: string) => ({ get }));
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => ({ collection: () => ({ doc }) }) }));
vi.mock('firebase-functions/v2', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

import { mayUseAi, readAiConsent, uploaderOf } from './consent';

const user = (data: Record<string, unknown> | undefined) => get.mockResolvedValue({ data: () => data });

describe('AI consent on the server', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    ['granted', { aiConsent: 'granted', aiConsentVersion: AI_CONSENT_VERSION }, true],
    ['declined', { aiConsent: 'declined', aiConsentVersion: AI_CONSENT_VERSION }, false],
    ['an older version', { aiConsent: 'granted', aiConsentVersion: '2020-01' }, false],
    ['not answered', {}, false],
    ['no user document', undefined, false],
  ])('%s', async (_name, data, expected) => {
    user(data);
    expect(await mayUseAi('u1')).toBe(expected);
    expect(doc).toHaveBeenCalledWith('u1');
  });

  it('no person: no, without a read', async () => {
    expect(await readAiConsent(undefined)).toBe(false);
    expect(await readAiConsent('')).toBe(false);
    expect(doc).not.toHaveBeenCalled();
  });

  it('unreadable: mayUseAi says no, readAiConsent throws', async () => {
    get.mockRejectedValue(new Error('unavailable'));
    expect(await mayUseAi('u1')).toBe(false);
    await expect(readAiConsent('u1')).rejects.toThrow('unavailable');
  });

  it('reads the uploader from the file metadata', () => {
    expect(uploaderOf({ uploadedBy: 'u1' })).toBe('u1');
    expect(uploaderOf({ uploadedBy: '' })).toBeUndefined();
    expect(uploaderOf({})).toBeUndefined();
    expect(uploaderOf(undefined)).toBeUndefined();
  });
});
