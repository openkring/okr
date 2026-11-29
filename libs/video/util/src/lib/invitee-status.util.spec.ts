import { describe, expect, it } from 'vitest';
import type { CallInvitee } from '@okr/shared-models';

import { inviteeStatus } from './invitee-status.util';
import { buildJitsiUrl } from './jitsi-url.util';
import { VIDEO_RING_TIMEOUT_MS } from './video-gate.util';

const INVITED = '2026-11-29T10:00:00.000Z';
const at = (ms: number) => new Date(Date.parse(INVITED) + ms).toISOString();
const invitee = (state: CallInvitee['state'], invitedAt = INVITED): CallInvitee =>
  ({ state, name: 'Anna Muster', invitedBy: 'p1', invitedAt });

describe('inviteeStatus', () => {
  it('is ringing while ringing and younger than the ring timeout', () => {
    expect(inviteeStatus(invitee('ringing'), INVITED)).toBe('ringing');
    expect(inviteeStatus(invitee('ringing'), at(VIDEO_RING_TIMEOUT_MS - 1))).toBe('ringing');
  });
  it('is noAnswer once a ringing invitee reaches the ring timeout', () => {
    expect(inviteeStatus(invitee('ringing'), at(VIDEO_RING_TIMEOUT_MS))).toBe('noAnswer');
    expect(inviteeStatus(invitee('ringing'), at(10 * 60_000))).toBe('noAnswer');
  });
  it('is noAnswer for a ringing invitee with an unreadable invitedAt', () => {
    expect(inviteeStatus(invitee('ringing', ''), INVITED)).toBe('noAnswer');
  });
  it('maps the server states', () => {
    expect(inviteeStatus(invitee('missed'), INVITED)).toBe('noAnswer');
    expect(inviteeStatus(invitee('cancelled'), INVITED)).toBe('noAnswer');
    expect(inviteeStatus(invitee('accepted'), at(VIDEO_RING_TIMEOUT_MS * 10))).toBe('joined');
    expect(inviteeStatus(invitee('declined'), INVITED)).toBe('declined');
    expect(inviteeStatus(invitee('left'), INVITED)).toBe('left');
  });
});

describe('buildJitsiUrl', () => {
  it('puts the room and the pass into the address, encoded', () => {
    expect(buildJitsiUrl('meet.kring.ch', 'scs-ab12', 'a.b.c')).toBe('https://meet.kring.ch/scs-ab12?jwt=a.b.c');
    expect(buildJitsiUrl('meet.kring.ch', 'a b', 'x+y')).toBe('https://meet.kring.ch/a%20b?jwt=x%2By');
  });
});
