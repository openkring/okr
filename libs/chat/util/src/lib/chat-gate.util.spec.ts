import { describe, expect, it } from 'vitest';
import { chatBadgePartReady, chatGateOf, isChatUnavailable } from './chat-gate.util';

const base = { signedIn: true, featuresSettled: true, chatEnabled: true, blocked: false };

describe('chatGateOf', () => {
  it('is none when signed out, whatever else holds', () => {
    expect(chatGateOf({ ...base, signedIn: false, chatEnabled: false, blocked: true })).toBe('none');
  });

  it('is pending while the feature set has not loaded', () => {
    expect(chatGateOf({ ...base, featuresSettled: false })).toBe('pending');
    expect(chatGateOf({ ...base, featuresSettled: false, chatEnabled: false })).toBe('pending');
  });

  it('is off when the tenant switched chat off, also for a blocked person', () => {
    expect(chatGateOf({ ...base, chatEnabled: false })).toBe('off');
    expect(chatGateOf({ ...base, chatEnabled: false, blocked: true })).toBe('off');
  });

  it('is blocked or open when chat is on', () => {
    expect(chatGateOf({ ...base, blocked: true })).toBe('blocked');
    expect(chatGateOf(base)).toBe('open');
  });
});

describe('chatBadgePartReady', () => {
  it('is never ready while pending', () => {
    expect(chatBadgePartReady('pending', 'SYNCING', true)).toBe(false);
  });

  it('is ready for an open chat only after a live sync', () => {
    expect(chatBadgePartReady('open', 'PREPARED', true)).toBe(false);
    expect(chatBadgePartReady('open', null, true)).toBe(false);
    expect(chatBadgePartReady('open', 'SYNCING', true)).toBe(true);
  });

  it('is a true 0 when signed out, off or blocked', () => {
    expect(chatBadgePartReady('none', null, true)).toBe(true);
    expect(chatBadgePartReady('off', null, true)).toBe(true);
    expect(chatBadgePartReady('blocked', null, true)).toBe(true);
  });

  it('is a true 0 for a member who switched chat off in-app, also before the chat has synced', () => {
    expect(chatBadgePartReady('open', null, false)).toBe(true);
    expect(chatBadgePartReady('open', 'SYNCING', false)).toBe(true);
    expect(chatBadgePartReady('pending', null, false)).toBe(true);
  });
});

describe('isChatUnavailable', () => {
  it('ignores calls when off or blocked only', () => {
    expect(isChatUnavailable('off')).toBe(true);
    expect(isChatUnavailable('blocked')).toBe(true);
    expect(isChatUnavailable('open')).toBe(false);
    expect(isChatUnavailable('pending')).toBe(false);
    expect(isChatUnavailable('none')).toBe(false);
  });
});
