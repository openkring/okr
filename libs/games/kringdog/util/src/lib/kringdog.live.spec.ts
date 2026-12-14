import { describe, expect, it } from 'vitest';

import { Seat } from './kringdog.cards';
import { apply, isLegal, KringDogAction, KringDogState, legalPlays, newGame } from './kringdog.engine';
import {
  acceptGuestAction, AWAY_MS, guestState, HEARTBEAT_MS, INVITE_TTL_MS, hasDeclined, inviteName, isFreshInvite, isKringDogPublicState,
  LOST_MS, nextInvite, presenceOf, seatKinds, TABLE_NAME_MAX, TABLE_TTL_MS, toPublicState,
} from './kringdog.live';

/** A real mid-game state: exchange done, a few plays made. */
function midGame(): KringDogState {
  let s = newGame(7);
  for (let guard = 0; guard < 60 && s.phase !== 'over'; guard++) {
    if (s.phase === 'exchange') {
      const seat = ([0, 1, 2, 3] as Seat[]).find(x => s.given[x] === null)!;
      s = apply(s, { type: 'exchange', seat, cardId: s.hands[seat][0].id });
      continue;
    }
    const plays = legalPlays(s, s.turn);
    if (plays.length === 0) s = apply(s, { type: 'discard', seat: s.turn });
    else s = apply(s, { type: 'play', seat: s.turn, cardId: plays[0].cardId, as: plays[0].as, move: plays[0].moves[0] });
    if (guard > 8) break;
  }
  return s;
}

describe('seatKinds', () => {
  it('follows the spec seats table', () => {
    expect(seatKinds('with')).toEqual(['host', 'computer', 'guest', 'computer']);
    expect(seatKinds('against')).toEqual(['host', 'guest', 'computer', 'computer']);
    expect(seatKinds('four')).toEqual(['host', 'guest', 'guest', 'guest']);
  });
});

describe('presence constants', () => {
  it('equal Schieber values', () => {
    expect([HEARTBEAT_MS, AWAY_MS, LOST_MS, INVITE_TTL_MS, TABLE_TTL_MS]).toEqual([5_000, 20_000, 80_000, 300_000, 600_000]);
  });
  it('presenceOf', () => {
    expect(presenceOf(0, 19_999)).toBe('here');
    expect(presenceOf(0, 20_000)).toBe('away');
    expect(presenceOf(0, 80_000)).toBe('lost');
  });
});

describe('toPublicState', () => {
  it('has no hands, seed, deck or given, but counts and givenDone', () => {
    const s = newGame(3);
    const pub = toPublicState({ ...s, given: [5, null, 7, null] });
    const json = JSON.parse(JSON.stringify(pub)) as Record<string, unknown>;
    for (const k of ['hands', 'seed', 'deck', 'given']) expect(k in json).toBe(false);
    expect(pub.handCounts).toEqual(s.hands.map(h => h.length));
    expect(pub.givenDone).toEqual([true, false, true, false]);
    expect(isKringDogPublicState(json)).toBe(true);
  });
});

describe('guestState', () => {
  it('keeps only my hand real and rebuilds given', () => {
    const s = { ...newGame(3), given: [1, null, null, 2] as (number | null)[] };
    const g = guestState(toPublicState(s), s.hands[2], 2);
    expect(g.hands[2]).toEqual(s.hands[2]);
    expect(g.hands.map(h => h.length)).toEqual(s.hands.map(h => h.length));
    expect(g.hands[0].every(c => c.id < 0)).toBe(true);
    expect(g.given).toEqual([-1, null, null, -1]);
    expect(g.deck).toEqual([]);
    expect(g.seed).toBe(0);
  });
  it('gives the same legalPlays as the host for every seat on the move', () => {
    const s = midGame();
    expect(s.phase).toBe('play');
    const g = guestState(toPublicState(s), s.hands[s.turn], s.turn);
    expect(legalPlays(g, s.turn)).toEqual(legalPlays(s, s.turn));
    expect(legalPlays(g, s.turn).length).toBeGreaterThan(0);
  });
  it('sees an already given exchange card as given', () => {
    const s = { ...newGame(3), given: [null, null, 9, null] as (number | null)[] };
    const g = guestState(toPublicState(s), s.hands[2], 2);
    expect(isLegal(g, { type: 'exchange', seat: 2, cardId: s.hands[2][0].id })).toBe(false);
    expect(isLegal(g, { type: 'exchange', seat: 0, cardId: s.hands[0][0].id })).toBe(false);
  });
});

describe('isKringDogPublicState', () => {
  it('rejects hands, seed, bad counts and junk', () => {
    const pub = toPublicState(newGame(1));
    expect(isKringDogPublicState(pub)).toBe(true);
    expect(isKringDogPublicState({ ...pub, hands: [] })).toBe(false);
    expect(isKringDogPublicState({ ...pub, seed: 1 })).toBe(false);
    expect(isKringDogPublicState({ ...pub, handCounts: [1, 2, 3] })).toBe(false);
    expect(isKringDogPublicState({ ...pub, handCounts: [1, 2, 3, -1] })).toBe(false);
    expect(isKringDogPublicState({ ...pub, givenDone: [true] })).toBe(false);
    expect(isKringDogPublicState({ ...pub, marbles: [] })).toBe(false);
    expect(isKringDogPublicState(null)).toBe(false);
  });
});

describe('acceptGuestAction', () => {
  const s = midGame();
  const play = legalPlays(s, s.turn)[0];
  const ok: KringDogAction = { type: 'play', seat: s.turn, cardId: play.cardId, as: play.as, move: play.moves[0] };
  it('accepts a legal action of the guest seat with a new id', () => {
    expect(acceptGuestAction(s, ok, s.turn, 'a', 'b')).toBe(true);
    expect(acceptGuestAction(s, ok, s.turn, null, 'b')).toBe(true);
  });
  it('rejects a repeated id, another seat, or an illegal action', () => {
    expect(acceptGuestAction(s, ok, s.turn, 'b', 'b')).toBe(false);
    expect(acceptGuestAction(s, ok, ((s.turn + 1) % 4) as Seat, 'a', 'b')).toBe(false);
    expect(acceptGuestAction(s, { ...ok, cardId: -999 }, s.turn, 'a', 'b')).toBe(false);
  });
});

describe('invitations', () => {
  const t0 = Date.parse('2026-12-14T10:00:00.000Z');
  const iso = (ms: number): string => new Date(ms).toISOString();

  it('isFreshInvite is true only within INVITE_TTL_MS and false for a broken date', () => {
    expect(isFreshInvite(iso(t0), t0 + INVITE_TTL_MS - 1)).toBe(true);
    expect(isFreshInvite(iso(t0), t0 + INVITE_TTL_MS)).toBe(false);
    expect(isFreshInvite('not a date', t0)).toBe(false);
  });

  it('nextInvite picks the newest fresh invitation not shown yet', () => {
    const seats = [{ kind: 'host', personKey: 'pA' }, { kind: 'guest', personKey: 'pE' }];
    const invites = [
      { okey: 'a', createdAt: iso(t0), seats },
      { okey: 'b', createdAt: iso(t0 + 60_000), seats },
      { okey: 'c', createdAt: iso(t0 - INVITE_TTL_MS), seats },
    ];
    const now = t0 + 90_000;
    expect(nextInvite(invites, new Set(), now, 'pE')?.okey).toBe('b');
    expect(nextInvite(invites, new Set(['b']), now, 'pE')?.okey).toBe('a');
    expect(nextInvite(invites, new Set(['a', 'b']), now, 'pE')).toBeUndefined();
  });

  it('nextInvite skips an invitation the member declined, even after a reload (R12)', () => {
    const declined = [
      { kind: 'host', personKey: 'pA' }, { kind: 'guest', personKey: 'pE', accepted: false },
      { kind: 'guest', personKey: 'pC' }, { kind: 'guest', personKey: 'pD', accepted: true },
    ];
    const invites = [{ okey: 'a', createdAt: iso(t0), seats: declined }];
    expect(hasDeclined(declined, 'pE')).toBe(true);
    expect(hasDeclined(declined, 'pC')).toBe(false); // not answered yet
    expect(hasDeclined(declined, 'pD')).toBe(false);
    expect(nextInvite(invites, new Set(), t0 + 1_000, 'pE')).toBeUndefined();
    expect(nextInvite(invites, new Set(), t0 + 1_000, 'pC')?.okey).toBe('a');
  });

  it('inviteName trims, bounds and escapes the name for the HTML toast', () => {
    expect(inviteName('  <b>Anna & "Bo"</b> ')).toBe('&lt;b&gt;Anna &amp; &quot;Bo&quot;&lt;/b&gt;');
    expect(inviteName('x'.repeat(100))).toHaveLength(TABLE_NAME_MAX);
  });
});
