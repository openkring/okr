import { describe, expect, it } from 'vitest';

import { isSyncMessage, presentationChannelName } from './presentation-sync';

describe('presentationChannelName', () => {
  it('prefixes the key', () => expect(presentationChannelName('abc')).toBe('okr-presentation-abc'));
});

describe('isSyncMessage', () => {
  it('accepts valid messages', () => {
    expect(isSyncMessage({ type: 'hello' })).toBe(true);
    expect(isSyncMessage({ type: 'goto', index: 2 })).toBe(true);
    expect(isSyncMessage({ type: 'state', index: 0, auto: false })).toBe(true);
  });

  it('rejects null, undefined and non-objects', () => {
    for (const v of [null, undefined, 'goto', 5, true]) expect(isSyncMessage(v)).toBe(false);
  });

  it('rejects unknown types and a missing type', () => {
    expect(isSyncMessage({ type: 'bye' })).toBe(false);
    expect(isSyncMessage({})).toBe(false);
  });

  it('rejects goto/state without a finite numeric index', () => {
    expect(isSyncMessage({ type: 'goto' })).toBe(false);
    expect(isSyncMessage({ type: 'goto', index: '1' })).toBe(false);
    expect(isSyncMessage({ type: 'goto', index: NaN })).toBe(false);
    expect(isSyncMessage({ type: 'goto', index: Infinity })).toBe(false);
    expect(isSyncMessage({ type: 'state', auto: true })).toBe(false);
    expect(isSyncMessage({ type: 'state', index: NaN, auto: true })).toBe(false);
  });

  it('rejects state without a boolean auto', () => {
    expect(isSyncMessage({ type: 'state', index: 1 })).toBe(false);
    expect(isSyncMessage({ type: 'state', index: 1, auto: 'yes' })).toBe(false);
  });
});
