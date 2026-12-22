import { describe, expect, it } from 'vitest';
import type { CallModel } from '@okr/shared-models';
import { onlineMeetingRoomName } from '../calendar/online-meeting.logic';
import { answer, callAfterErasure, expireRinging, invite, isBusyIn, isCallEnded, leave, newCall, personKeysOfRoomMembers, rejoin, videoCallRoomName } from './video-call.logic';

const T0 = '2026-11-29T10:00:00.000Z';
const T10S = '2026-11-29T10:00:10.000Z';
const T20S = '2026-11-29T10:00:20.000Z';
const T30S = '2026-11-29T10:00:30.000Z';
const T50S = '2026-11-29T10:00:50.000Z';
const T60S = '2026-11-29T10:01:00.000Z';
const T5H = '2026-11-29T15:00:00.000Z';
const T6H1S = '2026-11-29T16:00:01.000Z';

const A = { key: 'pA', name: 'Anna Alder' };
const B = { key: 'pB', name: 'Beat Brunner' };
const C = { key: 'pC', name: 'Carla Christen' };
const D = { key: 'pD', name: 'Dario Dietrich' };

function call(invitees = [B, C], origin: 'person' | 'chat' = 'person'): CallModel {
  return newCall({ callId: 'call1', tenantId: 'scs', caller: A, invitees, origin, nowIso: T0 });
}

describe('newCall', () => {
  it('newCall puts the caller in as accepted and every invitee in ringingKeys and participantKeys', () => {
    const c = call();
    expect(c.okey).toBe('call1');
    expect(c.tenants).toEqual(['scs']);
    expect(c.callerKey).toBe('pA');
    expect(c.callerName).toBe('Anna Alder');
    expect(c.origin).toBe('person');
    expect(c.matrixRoomId).toBe('');
    expect(c.state).toBe('ringing');
    expect(c.invitees['pA']).toEqual({ state: 'accepted', name: 'Anna Alder', invitedBy: 'pA', invitedAt: T0, answeredAt: T0 });
    expect(c.invitees['pB']).toEqual({ state: 'ringing', name: 'Beat Brunner', invitedBy: 'pA', invitedAt: T0 });
    expect(c.invitees['pC'].state).toBe('ringing');
    expect(c.ringingKeys).toEqual(['pB', 'pC']);
    expect(c.participantKeys).toEqual(['pA', 'pB', 'pC']);
    expect(c.createdAt).toBe(T0);
    expect(c.endedAt).toBe('');
    expect(c.expireAt?.toISOString()).toBe('2026-12-29T10:00:00.000Z');
  });

  it('keeps the chat room id and drops the caller and repeated keys from the invitees', () => {
    const c = newCall({ callId: 'call2', tenantId: 'scs', caller: A, invitees: [B, A, B], origin: 'chat', matrixRoomId: '!room:kring.ch', nowIso: T0 });
    expect(c.origin).toBe('chat');
    expect(c.matrixRoomId).toBe('!room:kring.ch');
    expect(c.ringingKeys).toEqual(['pB']);
    expect(c.participantKeys).toEqual(['pA', 'pB']);
    expect(c.invitees['pA'].state).toBe('accepted');
  });

  it('puts big-room members into participantKeys only, without ringing them', () => {
    const c = newCall({
      callId: 'call3', tenantId: 'scs', caller: A, invitees: [], origin: 'chat', matrixRoomId: '!big:kring.ch',
      extraParticipantKeys: ['pM', 'pN', 'pA', 'pM', ''], nowIso: T0,
    });
    expect(Object.keys(c.invitees)).toEqual(['pA']);
    expect(c.ringingKeys).toEqual([]);
    expect(c.participantKeys).toEqual(['pA', 'pM', 'pN']);
    expect(rejoin(c, 'pN', T20S, 'Nora Nef').result).toBe('ok');
  });
});

describe('answer', () => {
  it('answer removes the key from ringingKeys', () => {
    const c = call();
    const acc = answer(c, 'pB', true, T10S);
    expect(acc.result).toBe('accepted');
    expect(acc.missedKeys).toEqual([]);
    expect(acc.call.invitees['pB']).toMatchObject({ state: 'accepted', answeredAt: T10S });
    expect(acc.call.state).toBe('active');
    expect(acc.call.ringingKeys).toEqual(['pC']);
    expect(acc.call.participantKeys).toEqual(['pA', 'pB', 'pC']);

    const dec = answer(c, 'pB', false, T10S);
    expect(dec.result).toBe('declined');
    expect(dec.call.invitees['pB']).toMatchObject({ state: 'declined', answeredAt: T10S });
    expect(dec.call.state).toBe('ringing');
    expect(dec.call.ringingKeys).toEqual(['pC']);

    // the input is never mutated
    expect(c.ringingKeys).toEqual(['pB', 'pC']);
    expect(c.invitees['pB'].state).toBe('ringing');
  });

  it('answer after 45 s is refused and marks missed', () => {
    // one invitee: nobody else is left → 'ended'
    const solo = answer(call([B]), 'pB', true, T50S);
    expect(solo.result).toBe('ended');
    expect(solo.call.invitees['pB'].state).toBe('missed');
    expect(solo.call.ringingKeys).toEqual([]);

    expect(solo.missedKeys).toEqual(['pB']);

    // the caller is never ringing: answering as the caller → 'not-ringing'
    const active = invite(answer(call([B]), 'pB', true, T10S).call, 'pB', [C], T30S).call;
    expect(answer(active, 'pA', true, T50S).result).toBe('not-ringing');

    // a second invitee rung later still rings → the late first invitee gets 'not-ringing'
    const both = invite(call([B]), 'pA', [C], T30S).call;
    const lateB = answer(both, 'pB', true, T50S);
    expect(lateB.result).toBe('not-ringing');
    expect(lateB.missedKeys).toEqual(['pB']);
    expect(lateB.call.invitees['pB'].state).toBe('missed');
    expect(lateB.call.ringingKeys).toEqual(['pC']);
    expect(lateB.call.ringingKeys).not.toContain('pB');
  });

  it('refuses a key that is not ringing', () => {
    const c = answer(call(), 'pB', false, T10S).call;
    expect(answer(c, 'pB', true, T20S).result).toBe('not-ringing');
    expect(answer(c, 'pX', true, T20S).result).toBe('not-ringing');
  });
});

describe('expireRinging', () => {
  it('marks ringing invitees older than 45 s as missed and lists them', () => {
    const c = invite(call([B]), 'pA', [C], T30S).call;
    const r = expireRinging(c, T50S);
    expect(r.missedKeys).toEqual(['pB']);
    expect(r.call.invitees['pB'].state).toBe('missed');
    expect(r.call.invitees['pC'].state).toBe('ringing');
    expect(r.call.ringingKeys).toEqual(['pC']);
    expect(r.call.state).toBe('ringing');
  });

  it('ends a call older than 6 h', () => {
    const c = answer(call([B]), 'pB', true, T10S).call;
    const r = expireRinging(c, T6H1S);
    expect(r.call.state).toBe('ended');
    expect(r.call.endedAt).toBe('2026-11-29T16:00:00.000Z');
  });
});

describe('invite', () => {
  it('invite ignores keys already present and the inviter', () => {
    const c = answer(call([B]), 'pB', true, T10S).call;
    const dup = invite(c, 'pB', [B, A], T20S);
    expect(dup.result).toBe('ok');
    expect(dup.rungKeys).toEqual([]);
    expect(dup.call.invitees['pB'].state).toBe('accepted');

    const self = invite(c, 'pB', [B], T20S);
    expect(self.rungKeys).toEqual([]);

    const repeated = invite(c, 'pB', [D, D], T20S);
    expect(repeated.result).toBe('ok');
    expect(repeated.rungKeys).toEqual(['pD']);
    expect(repeated.call.invitees['pD']).toEqual({ state: 'ringing', name: 'Dario Dietrich', invitedBy: 'pB', invitedAt: T20S });
    expect(repeated.call.ringingKeys).toEqual(['pD']);
    expect(repeated.call.participantKeys).toEqual(['pA', 'pB', 'pD']);

    const again = invite(repeated.call, 'pA', [D], T30S);
    expect(again.rungKeys).toEqual([]);
  });

  it('invite by a declined or missed person is refused', () => {
    const declined = answer(call(), 'pB', false, T10S).call;
    expect(invite(declined, 'pB', [D], T20S).result).toBe('not-participant');
    const missed = expireRinging(call(), T50S).call;
    expect(invite(missed, 'pC', [D], T60S).result).toBe('not-participant');
    expect(invite(call(), 'pX', [D], T10S).result).toBe('not-participant');
    expect(invite(call(), 'pB', [D], T10S).result).toBe('not-participant'); // still ringing
  });

  it('invite rings again a person who declined, missed or left (R7)', () => {
    // pB declines, pC misses, pD accepts and leaves; pA (caller) is still in the call
    const c0 = answer(answer(call([B, C, D]), 'pB', false, T10S).call, 'pD', true, T10S).call;
    const c1 = leave(c0, 'pD', T20S).call;
    const r = invite(c1, 'pA', [B, C, D], T50S);
    expect(r.result).toBe('ok');
    expect(r.missedKeys).toEqual(['pC']);
    expect(r.rungKeys).toEqual(['pB', 'pC', 'pD']);
    for (const k of ['pB', 'pC', 'pD']) {
      expect(r.call.invitees[k]).toEqual(expect.objectContaining({ state: 'ringing', invitedBy: 'pA', invitedAt: T50S }));
    }
    expect(r.call.ringingKeys).toEqual(['pB', 'pC', 'pD']);
  });

  it('lists invitees that timed out before the invite in missedKeys', () => {
    const c = answer(call([B, C]), 'pB', true, T10S).call;
    const r = invite(c, 'pB', [D], T50S);
    expect(r.missedKeys).toEqual(['pC']);
    expect(r.call.invitees['pC'].state).toBe('missed');
    expect(r.rungKeys).toEqual(['pD']);
  });

  it('refuses an invite into an ended call', () => {
    const ended = leave(call([B]), 'pA', T10S).call;
    expect(invite(ended, 'pA', [D], T20S).result).toBe('ended');
  });
});

describe('rejoin', () => {
  it('rejoin works for accepted and left, not for declined or missed', () => {
    const c = answer(answer(call([B, C, D]), 'pB', true, T10S).call, 'pC', false, T10S).call;
    expect(rejoin(c, 'pB', T20S).result).toBe('ok');
    expect(rejoin(c, 'pA', T20S).result).toBe('ok');
    const left = leave(c, 'pB', T20S).call;
    expect(left.invitees['pB'].state).toBe('left');
    const back = rejoin(left, 'pB', T30S);
    expect(back.result).toBe('ok');
    expect(back.call.invitees['pB'].state).toBe('accepted');
    expect(rejoin(c, 'pC', T20S).result).toBe('not-participant');
    const missed = expireRinging(c, T60S).call;
    expect(missed.invitees['pD'].state).toBe('missed');
    expect(rejoin(missed, 'pD', T60S).result).toBe('not-participant');
    expect(rejoin(c, 'pX', T20S).result).toBe('not-participant');
  });

  it('rejoin admits a room member of a big-room call', () => {
    const big: CallModel = { ...call([], 'chat'), participantKeys: ['pA', 'pM'] };
    const r = rejoin(big, 'pM', T20S, 'Mia Meier');
    expect(r.result).toBe('ok');
    expect(r.call.invitees['pM']).toEqual({ state: 'accepted', name: 'Mia Meier', invitedBy: 'pA', invitedAt: T20S, answeredAt: T20S });
    expect(r.call.state).toBe('active');
    expect(r.call.participantKeys).toEqual(['pA', 'pM']);
    expect(r.call.ringingKeys).toEqual([]);
  });

  it('lists invitees that timed out before the rejoin in missedKeys', () => {
    const c = answer(call([B, C]), 'pB', true, T10S).call;
    const r = rejoin(c, 'pB', T50S);
    expect(r.result).toBe('ok');
    expect(r.missedKeys).toEqual(['pC']);
    expect(rejoin(r.call, 'pB', T60S).missedKeys).toEqual([]);
  });
});

describe('leave', () => {
  it('leave by the only accepted participant cancels ringing invitees and lists them as missed recipients', () => {
    const r = leave(call(), 'pA', T10S);
    expect(r.call.invitees['pA'].state).toBe('left');
    expect(r.call.invitees['pB'].state).toBe('cancelled');
    expect(r.call.invitees['pC'].state).toBe('cancelled');
    expect(r.missedKeys).toEqual(['pB', 'pC']);
    expect(r.call.ringingKeys).toEqual([]);
    expect(r.call.state).toBe('ended');
    expect(r.call.endedAt).toBe(T10S);
    expect(r.call.participantKeys).toEqual(['pA', 'pB', 'pC']);
  });

  it('keeps the call going while another participant is still in it', () => {
    const c = answer(call(), 'pB', true, T10S).call;
    const r = leave(c, 'pA', T20S);
    expect(r.call.state).toBe('active');
    expect(r.call.invitees['pC'].state).toBe('ringing');
    expect(r.missedKeys).toEqual([]);
  });

  it('a second leave of an ended call changes nothing', () => {
    const ended = leave(call(), 'pA', T10S).call;
    const r = leave(ended, 'pA', T20S);
    expect(r.missedKeys).toEqual([]);
    expect(r.call.endedAt).toBe(T10S);
  });
});

describe('isCallEnded', () => {
  it('a call older than 6 h counts as ended', () => {
    const c = answer(call([B]), 'pB', true, T10S).call;
    expect(isCallEnded(c, T5H)).toBe(false);
    expect(isCallEnded(c, T6H1S)).toBe(true);
    expect(rejoin(c, 'pB', T6H1S).result).toBe('ended');
    expect(isCallEnded(leave(c, 'pA', T20S).call, T20S)).toBe(false);
    expect(isCallEnded(leave(leave(c, 'pA', T20S).call, 'pB', T30S).call, T30S)).toBe(true);
  });
});

describe('videoCallRoomName', () => {
  it('videoCallRoomName differs from onlineMeetingRoomName for the same key and is stable', () => {
    const room = videoCallRoomName('scs', 'abc', 'secret');
    expect(room).toBe(videoCallRoomName('scs', 'abc', 'secret'));
    expect(room).toMatch(/^scs-c-[0-9a-f]{16}$/);
    expect(room).not.toBe(onlineMeetingRoomName('scs', 'abc', 'secret'));
    expect(room.slice(-16)).not.toBe(onlineMeetingRoomName('scs', 'abc', 'secret').slice(-16));
    expect(videoCallRoomName('scs', 'abd', 'secret')).not.toBe(room);
    expect(videoCallRoomName('scs', 'abc', 'other')).not.toBe(room);
  });
});

describe('personKeysOfRoomMembers', () => {
  it('maps lowercased Matrix localparts back to the mixed-case personKeys and drops strangers', () => {
    const byLocalpart = new Map([['annacaller', 'AnnaCaller'], ['beatxy', 'BeatXy']]);
    expect(personKeysOfRoomMembers(['annacaller', 'beatxy', 'stranger', 'BeatXy'], byLocalpart)).toEqual(['AnnaCaller', 'BeatXy']);
    expect(personKeysOfRoomMembers([], byLocalpart)).toEqual([]);
  });
});

describe('callAfterErasure', () => {
  it('drops unlisted invitees, clears their invitedBy stamps and the caller fields', () => {
    const c = call([B, C]);
    const doc = { ...c, participantKeys: ['pB', 'pC'] } as unknown as Record<string, unknown>;
    const patch = callAfterErasure(doc);
    expect(Object.keys(patch['invitees'] as object)).toEqual(['pB', 'pC']);
    expect((patch['invitees'] as Record<string, { invitedBy: string }>)['pB'].invitedBy).toBe('');
    expect(patch['callerKey']).toBe('');
    expect(patch['callerName']).toBe('');
  });

  it('returns nothing when everybody is still listed', () => {
    const c = call([B]);
    expect(callAfterErasure(c as unknown as Record<string, unknown>)).toEqual({});
  });
});

describe('isBusyIn', () => {
  it('a caller is busy while an invitee still rings, an answered pair is busy', () => {
    const c = call([B]);
    expect(isBusyIn(c, 'pA', T10S)).toBe(true);
    expect(isBusyIn(c, 'pB', T10S)).toBe(false);
    const { call: talking } = answer(c, 'pB', true, T10S);
    expect(isBusyIn(talking, 'pA', T20S)).toBe(true);
    expect(isBusyIn(talking, 'pB', T20S)).toBe(true);
  });

  it('nobody is busy alone: the ring timed out, the other left, or the call ended', () => {
    const c = call([B]);
    expect(isBusyIn(c, 'pA', T60S)).toBe(false);
    const { call: talking } = answer(c, 'pB', true, T10S);
    expect(isBusyIn(leave(talking, 'pB', T20S).call, 'pA', T30S)).toBe(false);
    expect(isBusyIn(talking, 'pA', T6H1S)).toBe(false);
  });
});
