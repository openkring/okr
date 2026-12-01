import { describe, expect, it } from 'vitest';
import { CallInvitee, CallModel } from '@okr/shared-models';

import { inviteeStatus, missedCallOutcome, nobodyAnswered } from './invitee-status.util';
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
    expect(buildJitsiUrl('meet.kring.ch', 'scs-ab12', 'a.b.c')).toBe('https://meet.kring.ch/scs-ab12?jwt=a.b.c#config.disableDeepLinking=true&config.deeplinking.disabled=true');
    expect(buildJitsiUrl('meet.kring.ch', 'a b', 'x+y')).toBe('https://meet.kring.ch/a%20b?jwt=x%2By#config.disableDeepLinking=true&config.deeplinking.disabled=true');
  });
});

describe('nobodyAnswered', () => {
  const call = (states: Record<string, CallInvitee['state']>): CallModel => Object.assign(new CallModel(), {
    callerKey: 'A',
    invitees: Object.fromEntries(Object.entries(states).map(([k, s]) => [k, invitee(s)])),
  });
  const late = at(VIDEO_RING_TIMEOUT_MS + 1);

  it('is true for the caller when everybody declined or did not answer', () => {
    expect(nobodyAnswered(call({ A: 'accepted', B: 'declined', C: 'declined' }), 'A', INVITED)).toBe(true);
    expect(nobodyAnswered(call({ A: 'accepted', B: 'declined', C: 'ringing' }), 'A', late)).toBe(true);
  });
  it('is false for the caller when one invitee accepted', () => {
    expect(nobodyAnswered(call({ A: 'accepted', B: 'accepted', C: 'declined' }), 'A', INVITED)).toBe(false);
  });
  it('is false for a callee who is in the call with the caller', () => {
    expect(nobodyAnswered(call({ A: 'accepted', B: 'accepted', C: 'declined' }), 'B', INVITED)).toBe(false);
  });
  it('is false for the caller while somebody still rings within the ring timeout', () => {
    expect(nobodyAnswered(call({ A: 'accepted', B: 'declined', C: 'ringing' }), 'A', at(VIDEO_RING_TIMEOUT_MS - 1))).toBe(false);
  });
  it('is false when nobody but the caller was invited', () => {
    expect(nobodyAnswered(call({ A: 'accepted' }), 'A', INVITED)).toBe(false);
  });
});

describe('missedCallOutcome', () => {
  const call = (states: Record<string, CallInvitee['state']>): CallModel => Object.assign(new CallModel(), {
    callerKey: 'A',
    invitees: Object.fromEntries(Object.entries(states).map(([k, s]) => [k, invitee(s)])),
  });

  it('is missed when every invitee declined, missed or was cancelled', () => {
    expect(missedCallOutcome(call({ A: 'left', B: 'declined', C: 'missed', D: 'cancelled' }), 'A')).toBe('missed');
    expect(missedCallOutcome(call({ A: 'accepted', B: 'cancelled' }), 'A')).toBe('missed');
  });
  it('is not-missed once somebody joined, even if they left again', () => {
    expect(missedCallOutcome(call({ A: 'left', B: 'left', C: 'cancelled' }), 'A')).toBe('not-missed');
    expect(missedCallOutcome(call({ A: 'accepted', B: 'accepted' }), 'A')).toBe('not-missed');
  });
  it('is open while an invitee still rings in the document', () => {
    expect(missedCallOutcome(call({ A: 'left', B: 'declined', C: 'ringing' }), 'A')).toBe('open');
  });
  it('is not-missed for anybody but the caller', () => {
    expect(missedCallOutcome(call({ A: 'left', B: 'cancelled' }), 'B')).toBe('not-missed');
    expect(missedCallOutcome(call({ A: 'left', B: 'cancelled' }), '')).toBe('not-missed');
  });
  it('is not-missed when nobody but the caller was rung (a big room)', () => {
    expect(missedCallOutcome(call({ A: 'left' }), 'A')).toBe('not-missed');
  });
});
