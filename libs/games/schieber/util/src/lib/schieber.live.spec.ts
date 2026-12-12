import { describe, expect, it } from 'vitest';

import { cardId } from './schieber.cards';
import { SchieberState, apply, createSchieber } from './schieber.engine';
import {
  INVITE_TTL_MS, blocksInvites, cardsLeft, guestState, inviteName, isClockGap, isStoredLive, tableGoneTooLong, isFreshInvite, isSchieberPublicState, presenceOf, rotateState, toPublicState,
} from './schieber.live';
import { legalCards } from './schieber.rules';

const chosen = (seed = 1): SchieberState => apply(createSchieber(seed, { id: 'g' }), { type: 'chooseTrump', seat: createSchieber(seed).announcer, trump: 'eicheln' });

function playOne(s: SchieberState): SchieberState {
  return apply(s, { type: 'playCard', seat: s.turn, card: legalCards(s.hands[s.turn], s.trick, s.trump!)[0] });
}

/** A seed whose deal gives at least two seats a Weis, so the filter is visible. */
function stateWithWeis(): SchieberState {
  for (let seed = 1; seed < 500; seed++) {
    const s = chosen(seed);
    if (s.declared.filter(d => d.weis.length).length >= 2) return s;
  }
  throw new Error('no seed with Weis');
}

describe('toPublicState', () => {
  it('has neither hands nor seed, only the hand sizes', () => {
    const pub = toPublicState(createSchieber(1));
    expect('hands' in pub).toBe(false);
    expect('seed' in pub).toBe(false);
    expect(pub.handCounts).toEqual([9, 9, 9, 9]);
  });

  it('names no card of another hand', () => {
    const s = chosen();
    const json = JSON.stringify(toPublicState(s));
    for (const c of s.hands[1]) expect(json).not.toContain(`{"suit":"${c.suit}","rank":${c.rank}}`);
  });

  it('shows a Weis only once its seat has played in the first trick, then all of them', () => {
    let s = stateWithWeis();
    expect(toPublicState(s).declared).toEqual([]);
    s = playOne(s);
    const first = s.played[0].seat;
    expect(toPublicState(s).declared.map(d => d.seat)).toEqual(s.declared.filter(d => d.seat === first).map(d => d.seat));
    s = playOne(playOne(playOne(s)));
    expect(toPublicState(s).declared).toEqual(s.declared);
  });
});

describe('guestState', () => {
  it('puts only my hand back', () => {
    const s = chosen();
    const g = guestState(toPublicState(s), s.hands[2], 2);
    expect(g.hands[2].map(cardId)).toEqual(s.hands[2].map(cardId));
    expect(g.hands[0]).toEqual([]);
    expect(g.hands[1]).toEqual([]);
    expect(g.hands[3]).toEqual([]);
    expect(g.seed).toBe(0);
  });
});

describe('rotateState', () => {
  it('moves seat 2 to the bottom and back', () => {
    const s = playOne(chosen());
    const r = rotateState(s, 2);
    expect(r.turn).toBe((s.turn + 2) % 4);
    expect(r.hands[0]).toEqual(s.hands[2]);
    expect(r.trick[0].seat).toBe((s.trick[0].seat + 2) % 4);
    expect(rotateState(r, 2)).toEqual(s);
  });

  it('leaves the state alone for 0', () => {
    const s = chosen();
    expect(rotateState(s, 0)).toEqual(s);
  });
});

describe('isSchieberPublicState', () => {
  it('accepts a public state and rejects the rest', () => {
    const s = playOne(chosen());
    expect(isSchieberPublicState(toPublicState(s))).toBe(true);
    expect(isSchieberPublicState({})).toBe(false);
    expect(isSchieberPublicState(s)).toBe(false);
  });
});

describe('presenceOf', () => {
  it('is here, then away after 20 s, then lost after 80 s', () => {
    expect(presenceOf(0, 19_999)).toBe('here');
    expect(presenceOf(0, 20_000)).toBe('away');
    expect(presenceOf(0, 79_999)).toBe('away');
    expect(presenceOf(0, 80_000)).toBe('lost');
  });
});

describe('isFreshInvite', () => {
  it('lasts five minutes', () => {
    const at = '2026-12-12T10:00:00.000Z';
    const t = Date.parse(at);
    expect(isFreshInvite(at, t + INVITE_TTL_MS - 1000)).toBe(true);
    expect(isFreshInvite(at, t + INVITE_TTL_MS)).toBe(false);
    expect(isFreshInvite('', t)).toBe(false);
  });
});

describe('cardsLeft', () => {
  it('removes the cards my seat has played this hand', () => {
    let s = chosen();
    const dealt = s.hands[2];
    while (!s.played.some(p => p.seat === 2)) s = playOne(s);
    const mine = s.played.find(p => p.seat === 2)!.card;
    const left = cardsLeft(dealt, s.played, 2);
    expect(left).toHaveLength(8);
    expect(left.map(cardId)).not.toContain(cardId(mine));
    expect(left.map(cardId)).toEqual(s.hands[2].map(cardId));
  });
});

describe('isStoredLive', () => {
  it('accepts a host record with a game and a guest record without', () => {
    expect(isStoredLive({ tableId: 't', role: 'host', game: chosen(), savedAt: null })).toBe(true);
    expect(isStoredLive({ tableId: 't', role: 'guest', savedAt: '2026-12-12' })).toBe(true);
  });
  it('rejects a host record without a valid game, and junk', () => {
    expect(isStoredLive({ tableId: 't', role: 'host', game: {}, savedAt: null })).toBe(false);
    expect(isStoredLive({ tableId: '', role: 'guest', savedAt: null })).toBe(false);
    expect(isStoredLive(null)).toBe(false);
  });
});

describe('inviteName', () => {
  it('escapes markup, since the toast renders its message as HTML', () => {
    expect(inviteName('<img src=x onerror=alert(1)> & "Bo"')).toBe('&lt;img src=x onerror=alert(1)&gt; &amp; &quot;Bo&quot;');
  });
  it('trims and caps the name at 60 characters', () => {
    expect(inviteName('  Anna Muster ')).toBe('Anna Muster');
    expect(inviteName('x'.repeat(80))).toHaveLength(60);
  });
});

describe('isClockGap', () => {
  it('is false for a normal 1 s tick and true after the device slept', () => {
    expect(isClockGap(10_000, 11_000)).toBe(false);
    expect(isClockGap(10_000, 13_000)).toBe(false);
    expect(isClockGap(10_000, 13_001)).toBe(true);
    expect(isClockGap(10_000, 200_000)).toBe(true);
  });
});

describe('tableGoneTooLong', () => {
  it('waits 15 s before a missing table counts as gone', () => {
    expect(tableGoneTooLong(null, 99_000)).toBe(false);
    expect(tableGoneTooLong(10_000, 25_000)).toBe(false);
    expect(tableGoneTooLong(10_000, 25_001)).toBe(true);
  });
});

describe('blocksInvites', () => {
  const game = createSchieber(7, { id: 'g' });
  it('blocks while a live game is running', () => {
    expect(blocksInvites({ tableId: 't', role: 'guest', savedAt: null })).toBe(true);
    expect(blocksInvites({ tableId: 't', role: 'host', game, savedAt: null })).toBe(true);
  });
  it('does not block once the game is saved, or without a live game', () => {
    expect(blocksInvites({ tableId: 't', role: 'guest', savedAt: '20261212110000' })).toBe(false);
    expect(blocksInvites({ tableId: 't', role: 'host', game, savedAt: '20261212110000' })).toBe(false);
    expect(blocksInvites(null)).toBe(false);
    expect(blocksInvites({ junk: 1 })).toBe(false);
  });
});
