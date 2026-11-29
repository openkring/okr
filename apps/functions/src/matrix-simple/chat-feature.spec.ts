import { describe, expect, it } from 'vitest';
import { isChatOffIn } from './chat-feature';

describe('isChatOffIn', () => {
  it('is off for a feature list without chat', () => {
    expect(isChatOffIn(['calevent', 'task'])).toBe(true);
    expect(isChatOffIn([])).toBe(true);
  });

  it('is on for a feature list with chat', () => {
    expect(isChatOffIn(['calevent', 'chat'])).toBe(false);
  });

  it('is on for a legacy doc without the field, or a malformed one', () => {
    expect(isChatOffIn(undefined)).toBe(false);
    expect(isChatOffIn(null)).toBe(false);
    expect(isChatOffIn('chat')).toBe(false);
  });
});
