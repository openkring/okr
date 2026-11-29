import { describe, expect, it } from 'vitest';
import { isKioskCallRoom } from './kiosk-call-room.util';

describe('isKioskCallRoom', () => {
  it('is true when m.call.invite needs power level 100', () =>
    expect(isKioskCallRoom({ events: { 'm.call.invite': 100 } })).toBe(true));
  it('is false when m.call.invite is not raised', () => expect(isKioskCallRoom({ events: {} })).toBe(false));
  it('is false without power levels', () => expect(isKioskCallRoom(undefined)).toBe(false));
  it('is false when m.call.invite needs less than 100', () =>
    expect(isKioskCallRoom({ events: { 'm.call.invite': 50 } })).toBe(false));
});
