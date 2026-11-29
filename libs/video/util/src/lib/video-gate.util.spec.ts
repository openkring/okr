import { describe, expect, it } from 'vitest';
import { isVideoEnabledIn, VIDEO_CALL_MAX_MS, VIDEO_CHAT_RING_LIMIT, VIDEO_FEATURE_ID, VIDEO_RING_TIMEOUT_MS } from './video-gate.util';

describe('isVideoEnabledIn', () => {
  it('is true when the list contains video', () => expect(isVideoEnabledIn(['chat', 'video'])).toBe(true));
  it('is false when video is missing', () => expect(isVideoEnabledIn(['chat'])).toBe(false));
  it('is false for undefined (fail-closed)', () => expect(isVideoEnabledIn(undefined)).toBe(false));
  it('is false for a bare string', () => expect(isVideoEnabledIn('video')).toBe(false));
  it('is false for null', () => expect(isVideoEnabledIn(null)).toBe(false));
});

describe('constants', () => {
  it('match the spec', () => {
    expect(VIDEO_FEATURE_ID).toBe('video');
    expect(VIDEO_RING_TIMEOUT_MS).toBe(45_000);
    expect(VIDEO_CALL_MAX_MS).toBe(21_600_000);
    expect(VIDEO_CHAT_RING_LIMIT).toBe(8);
  });
});
