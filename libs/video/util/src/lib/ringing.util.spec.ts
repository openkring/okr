import { describe, expect, it } from 'vitest';
import { CallInvitee, CallModel } from '@okr/shared-models';

import { callLinkState, ringingCallToShow, shouldShowRinging } from './ringing.util';
import { VIDEO_RING_TIMEOUT_MS } from './video-gate.util';

const ME = 'me';
const T0 = '2026-11-29T10:00:00.000Z';
const at = (ms: number) => new Date(Date.parse(T0) + ms).toISOString();

const call = (okey: string, myState: CallInvitee['state'], invitedAt = T0): CallModel => Object.assign(new CallModel(), {
  okey,
  callerKey: 'caller',
  callerName: 'Anna Muster',
  invitees: {
    caller: { state: 'accepted', name: 'Anna Muster', invitedBy: 'caller', invitedAt },
    [ME]: { state: myState, name: 'Max Muster', invitedBy: 'caller', invitedAt },
  },
  ringingKeys: myState === 'ringing' ? [ME] : [],
});

describe('ringingCallToShow', () => {
  it('picks the newest of two ringing calls', () => {
    const older = call('older', 'ringing', T0);
    const newer = call('newer', 'ringing', at(5_000));
    expect(ringingCallToShow([older, newer], ME, at(10_000))?.okey).toBe('newer');
    expect(ringingCallToShow([newer, older], ME, at(10_000))?.okey).toBe('newer');
  });

  it('ignores a call where my state is accepted', () => {
    expect(ringingCallToShow([call('a', 'accepted')], ME, at(1_000))).toBeUndefined();
  });

  it('ignores a call that rang for 45 s or longer', () => {
    expect(ringingCallToShow([call('a', 'ringing')], ME, at(VIDEO_RING_TIMEOUT_MS - 1))?.okey).toBe('a');
    expect(ringingCallToShow([call('a', 'ringing')], ME, at(VIDEO_RING_TIMEOUT_MS))).toBeUndefined();
    expect(ringingCallToShow([call('a', 'ringing')], ME, at(VIDEO_RING_TIMEOUT_MS + 60_000))).toBeUndefined();
  });

  it('returns undefined for an empty list', () => {
    expect(ringingCallToShow([], ME, T0)).toBeUndefined();
  });

  it('returns undefined when I am not an invitee or have no key', () => {
    expect(ringingCallToShow([call('a', 'ringing')], 'someone-else', at(1_000))).toBeUndefined();
    expect(ringingCallToShow([call('a', 'ringing')], '', at(1_000))).toBeUndefined();
  });
});

describe('shouldShowRinging', () => {
  it('shows the ringing call while no call view is open on this device', () => {
    const c = call('a', 'ringing');
    expect(shouldShowRinging(c, false)).toBe(c);
  });
  it('shows nothing while a call view is open on this device', () => {
    expect(shouldShowRinging(call('a', 'ringing'), true)).toBeUndefined();
  });
  it('shows nothing when no call rings', () => {
    expect(shouldShowRinging(undefined, false)).toBeUndefined();
  });
});

describe('callLinkState', () => {
  const linked = (myState: CallInvitee['state'] | undefined, extra: Partial<CallModel> = {}): CallModel => {
    const c = call('c1', myState ?? 'accepted');
    if (!myState) delete c.invitees[ME];
    return Object.assign(c, { tenants: ['scs'], state: 'active', participantKeys: ['caller', ME], ...extra });
  };

  it('is ringing while my ring has not timed out', () => {
    expect(callLinkState(linked('ringing'), ME, 'scs', at(1_000))).toBe('ringing');
  });
  it('is over once my ring timed out', () => {
    expect(callLinkState(linked('ringing'), ME, 'scs', at(VIDEO_RING_TIMEOUT_MS))).toBe('over');
  });
  it('is joinable for a participant who is in the call or left it', () => {
    expect(callLinkState(linked('accepted'), ME, 'scs', T0)).toBe('joinable');
    expect(callLinkState(linked('left'), ME, 'scs', T0)).toBe('joinable');
  });
  it('is joinable for a member of a big room who was never rung', () => {
    expect(callLinkState(linked(undefined), ME, 'scs', T0)).toBe('joinable');
  });
  it('is over for whoever declined or missed the call', () => {
    expect(callLinkState(linked('declined'), ME, 'scs', T0)).toBe('over');
    expect(callLinkState(linked('missed'), ME, 'scs', T0)).toBe('over');
  });
  it('is over for an ended call, a missing call, another tenant or a stranger', () => {
    expect(callLinkState(linked('accepted', { state: 'ended' }), ME, 'scs', T0)).toBe('over');
    expect(callLinkState(undefined, ME, 'scs', T0)).toBe('over');
    expect(callLinkState(linked('accepted'), ME, 'other', T0)).toBe('over');
    expect(callLinkState(linked(undefined, { participantKeys: ['caller'] }), ME, 'scs', T0)).toBe('over');
    expect(callLinkState(linked('accepted'), '', 'scs', T0)).toBe('over');
  });
});
