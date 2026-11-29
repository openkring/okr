import { describe, expect, it } from 'vitest';
import { chatVideoCallMode, isKioskCallRoom } from './kiosk-call-room.util';

describe('isKioskCallRoom', () => {
  it('is true when m.call.invite needs power level 100', () =>
    expect(isKioskCallRoom({ events: { 'm.call.invite': 100 } })).toBe(true));
  it('is false when m.call.invite is not raised', () => expect(isKioskCallRoom({ events: {} })).toBe(false));
  it('is false without power levels', () => expect(isKioskCallRoom(undefined)).toBe(false));
  it('is false when m.call.invite needs less than 100', () =>
    expect(isKioskCallRoom({ events: { 'm.call.invite': 50 } })).toBe(false));
});

describe('chatVideoCallMode', () => {
  const base = { kioskCallRoom: false, videoEnabled: true, kioskOnly: false };
  it('is matrix in a kiosk call room, whatever the video block says', () => {
    expect(chatVideoCallMode({ ...base, kioskCallRoom: true })).toBe('matrix');
    expect(chatVideoCallMode({ ...base, kioskCallRoom: true, videoEnabled: false })).toBe('matrix');
  });
  it('is matrix in a kiosk call room for a kiosk-only account too (unchanged)', () => {
    expect(chatVideoCallMode({ ...base, kioskCallRoom: true, kioskOnly: true })).toBe('matrix');
  });
  it('is jitsi in any other room with the video block on', () => expect(chatVideoCallMode(base)).toBe('jitsi'));
  it('is none with the video block off', () => expect(chatVideoCallMode({ ...base, videoEnabled: false })).toBe('none'));
  it('is none for a kiosk-only account outside a kiosk call room', () =>
    expect(chatVideoCallMode({ ...base, kioskOnly: true })).toBe('none'));
});
