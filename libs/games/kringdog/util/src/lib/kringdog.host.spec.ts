import { describe, expect, it } from 'vitest';

import { Seat } from './kringdog.cards';
import { apply, KringDogState, legalPlays, newGame } from './kringdog.engine';
import {
  allAccepted, beatsSeen, CLOCK_GAP_MS, firstLegalAction, isClockGap, TABLE_GONE_GRACE_MS, tableGoneTooLong, buildSeats, computerSeats, computerSeatToAct, guestActionOf, guestKeysOf, guestSeats,
  handsToWrite, handSignature, handTtlDue, hostAccepts, isStoredLive, LiveSeat, presenceBySeat, reseat, seatAnswer,
  seatsBack, seatsLost,
  SERVER_FRESH_MS, actionAnswered, handsTtlDue, mayDeclareHostLost, sentMoveAnswered,
} from './kringdog.host';
import { AWAY_MS, INVITE_TTL_MS, LOST_MS, TABLE_TTL_MS, toPublicState } from './kringdog.live';

const host = { personKey: 'h', name: 'Hanna Host' };
const a = { personKey: 'a', name: 'Anna' };
const b = { personKey: 'b', name: 'Ben' };
const c = { personKey: 'c', name: 'Cleo' };

/** Plays the exchange through (every seat gives its first card). */
function afterExchange(s: KringDogState): KringDogState {
  let g = s;
  for (const seat of [0, 1, 2, 3] as Seat[]) g = apply(g, { type: 'exchange', seat, cardId: g.hands[seat][0].id });
  return g;
}

describe('buildSeats', () => {
  it('with: the guest is the partner at seat 2', () => {
    expect(buildSeats('with', host, [a])).toEqual([
      { kind: 'host', personKey: 'h', name: 'Hanna Host' }, { kind: 'computer' },
      { kind: 'guest', personKey: 'a', name: 'Anna' }, { kind: 'computer' },
    ]);
  });
  it('against: the guest sits at seat 1', () => {
    expect(buildSeats('against', host, [a]).map(s => s.kind)).toEqual(['host', 'guest', 'computer', 'computer']);
    expect(buildSeats('against', host, [a])[1].personKey).toBe('a');
  });
  it('four: the chosen partner sits at seat 2, the others at 1 and 3 in pick order', () => {
    const seats = buildSeats('four', host, [a, b, c], 'b');
    expect(seats.map(s => s.personKey)).toEqual(['h', 'a', 'b', 'c']);
    expect(buildSeats('four', host, [a, b, c], 'a').map(s => s.personKey)).toEqual(['h', 'b', 'a', 'c']);
    expect(guestKeysOf(seats)).toEqual(['a', 'b', 'c']);
    expect(guestSeats(seats)).toEqual([1, 2, 3]);
  });
});

describe('seatAnswer / allAccepted', () => {
  const created = '2026-12-14T10:00:00.000Z';
  const t0 = Date.parse(created);
  it('reads each guest seat: waiting, yes, no, expired; null for others', () => {
    expect(seatAnswer({ kind: 'computer' }, created, t0)).toBeNull();
    expect(seatAnswer({ kind: 'host', personKey: 'h' }, created, t0)).toBeNull();
    expect(seatAnswer({ kind: 'guest', personKey: 'a' }, created, t0 + 1000)).toBe('waiting');
    expect(seatAnswer({ kind: 'guest', personKey: 'a', accepted: true }, created, t0 + INVITE_TTL_MS + 1)).toBe('yes');
    expect(seatAnswer({ kind: 'guest', personKey: 'a', accepted: false }, created, t0)).toBe('no');
    expect(seatAnswer({ kind: 'guest', personKey: 'a' }, created, t0 + INVITE_TTL_MS)).toBe('expired');
  });
  it('the game starts only when every guest said yes', () => {
    const seats = buildSeats('four', host, [a, b, c], 'a');
    expect(allAccepted(seats)).toBe(false);
    const yes = seats.map(s => (s.kind === 'guest' ? { ...s, accepted: true } : s));
    expect(allAccepted(yes)).toBe(true);
    expect(allAccepted(yes.map((s, i) => (i === 3 ? { ...s, accepted: false } : s)))).toBe(false);
    expect(allAccepted(buildSeats('with', host, [a]).filter(s => s.kind !== 'guest'))).toBe(false);
  });
});

describe('reseat', () => {
  it('puts another person on a guest seat, unanswered, and leaves the others alone', () => {
    const seats: LiveSeat[] = buildSeats('four', host, [a, b, c], 'b').map(s => (s.kind === 'guest' ? { ...s, accepted: s.personKey !== 'c' } : s));
    const next = reseat(seats, 3, { personKey: 'd', name: 'Dora' });
    expect(next[3]).toEqual({ kind: 'guest', personKey: 'd', name: 'Dora' });
    expect(next[1]).toEqual(seats[1]);
    expect(guestKeysOf(next)).toEqual(['a', 'b', 'd']);
  });
  it('refuses a seat that is not a guest seat', () => {
    const seats = buildSeats('with', host, [a]);
    expect(reseat(seats, 1, { personKey: 'd', name: 'Dora' })).toBe(seats);
  });
});

describe('computerSeats / computerSeatToAct', () => {
  it('computers plus replaced guests; never the host', () => {
    expect(computerSeats(buildSeats('with', host, [a]), [])).toEqual([1, 3]);
    expect(computerSeats(buildSeats('with', host, [a]), [2])).toEqual([1, 2, 3]);
    expect(computerSeats(buildSeats('four', host, [a, b, c], 'a'), [])).toEqual([]);
  });
  it('exchange: the first computer seat that has not given yet', () => {
    const g = newGame(5);
    expect(computerSeatToAct(g, [1, 3])).toBe(1);
    const g1 = apply(g, { type: 'exchange', seat: 1, cardId: g.hands[1][0].id });
    expect(computerSeatToAct(g1, [1, 3])).toBe(3);
    expect(computerSeatToAct(g1, [])).toBeNull();
  });
  it('play: the seat on turn when a computer holds it', () => {
    const g = afterExchange(newGame(5));
    expect(computerSeatToAct(g, [g.turn])).toBe(g.turn);
    expect(computerSeatToAct(g, ([0, 1, 2, 3] as Seat[]).filter(s => s !== g.turn))).toBeNull();
    expect(computerSeatToAct({ ...g, phase: 'over' }, [0, 1, 2, 3])).toBeNull();
  });
});

describe('guestActionOf / hostAccepts', () => {
  const g = newGame(11);
  const card = g.hands[2][0].id;
  it('rebuilds a well-formed action and drops extra fields', () => {
    expect(guestActionOf({ type: 'exchange', seat: 2, cardId: card, extra: 1 }, 2)).toEqual({ type: 'exchange', seat: 2, cardId: card });
    expect(guestActionOf({ type: 'discard', seat: 2 }, 2)).toEqual({ type: 'discard', seat: 2 });
    const play = { type: 'play', seat: 2, cardId: 4, as: '7', move: { kind: 'split', parts: [{ marble: { seat: 2, n: 0 }, steps: 7, intoHome: false, x: 1 }] } };
    expect(guestActionOf(play, 2)).toEqual({ ...play, move: { kind: 'split', parts: [{ marble: { seat: 2, n: 0 }, steps: 7, intoHome: false }] } });
  });
  it('refuses another seat, unknown types and malformed moves', () => {
    expect(guestActionOf({ type: 'exchange', seat: 1, cardId: card }, 2)).toBeNull();
    expect(guestActionOf({ type: 'nextRound', seat: 2 }, 2)).toBeNull();
    expect(guestActionOf({ type: 'play', seat: 2, cardId: 1, as: 'X', move: { kind: 'out', marble: { seat: 2, n: 0 } } }, 2)).toBeNull();
    expect(guestActionOf({ type: 'play', seat: 2, cardId: 1, as: 'A', move: { kind: 'out', marble: { seat: 7, n: 0 } } }, 2)).toBeNull();
    expect(guestActionOf({ type: 'play', seat: 2, cardId: 1, as: '7', move: { kind: 'split', parts: 'x' } }, 2)).toBeNull();
    expect(guestActionOf(null, 2)).toBeNull();
  });
  it('accepts a new, legal action of the guest seat once', () => {
    const pending = { id: 'x1', action: { type: 'exchange', seat: 2, cardId: card } };
    expect(hostAccepts(g, pending, 2, null, [])).toEqual({ type: 'exchange', seat: 2, cardId: card });
    expect(hostAccepts(g, pending, 2, 'x1', [])).toBeNull(); // already taken
  });
  it('refuses an illegal action, a replaced seat and another seat', () => {
    expect(hostAccepts(g, { id: 'x2', action: { type: 'exchange', seat: 2, cardId: 9999 } }, 2, null, [])).toBeNull();
    expect(hostAccepts(g, { id: 'x3', action: { type: 'exchange', seat: 2, cardId: card } }, 2, null, [2])).toBeNull();
    expect(hostAccepts(g, { id: 'x4', action: { type: 'exchange', seat: 1, cardId: g.hands[1][0].id } }, 2, null, [])).toBeNull();
    const play = afterExchange(g);
    const other = ([0, 1, 2, 3] as Seat[]).find(s => s !== play.turn)!;
    expect(hostAccepts(play, { id: 'x5', action: { type: 'discard', seat: other } }, other, null, [])).toBeNull();
  });
  it('takes a legal play from legalPlays', () => {
    const play = afterExchange(g);
    const seat = play.turn;
    const lp = legalPlays(play, seat);
    const action = lp.length
      ? { type: 'play', seat, cardId: lp[0].cardId, as: lp[0].as, move: lp[0].moves[0] }
      : { type: 'discard', seat };
    expect(hostAccepts(play, { id: 'p', action: JSON.parse(JSON.stringify(action)) }, seat, null, [])).toEqual(action);
  });
});

describe('handsToWrite', () => {
  it('writes every guest hand at first, then only those that changed', () => {
    const g = newGame(3);
    const written = new Map<Seat, string>();
    expect(handsToWrite(g, [1, 3], written)).toEqual([1, 3]);
    written.set(1, handSignature(g.round, g.hands[1]));
    written.set(3, handSignature(g.round, g.hands[3]));
    expect(handsToWrite(g, [1, 3], written)).toEqual([]);
    // giving a card leaves the hand until the exchange completes
    const g1 = apply(g, { type: 'exchange', seat: 1, cardId: g.hands[1][0].id });
    expect(handsToWrite(g1, [1, 3], written)).toEqual([]);
    // the exchange swaps a card in every hand
    expect(handsToWrite(afterExchange(g), [1, 3], written)).toEqual([1, 3]);
  });
  it('a new round with the same cards still counts as changed', () => {
    expect(handSignature(0, [])).not.toBe(handSignature(1, []));
  });
});

describe('handTtlDue', () => {
  it('is due after half the table TTL', () => {
    expect(handTtlDue(0, TABLE_TTL_MS / 2 - 1)).toBe(false);
    expect(handTtlDue(0, TABLE_TTL_MS / 2)).toBe(true);
  });
});

describe('beatsSeen / presenceBySeat', () => {
  it('a changed or new counter is seen now; an unchanged one keeps its time', () => {
    const s1 = beatsSeen({}, { h: 1, a: 1 }, 100);
    expect(s1).toEqual({ h: { beat: 1, seenMs: 100 }, a: { beat: 1, seenMs: 100 } });
    const s2 = beatsSeen(s1, { h: 2, a: 1 }, 5000);
    expect(s2).toEqual({ h: { beat: 2, seenMs: 5000 }, a: { beat: 1, seenMs: 100 } });
  });
  it('presence per real seat for the other humans; null for me and the computers', () => {
    const seats = buildSeats('with', host, [a]);
    const seen = { h: { beat: 1, seenMs: 0 }, a: { beat: 1, seenMs: 0 } };
    expect(presenceBySeat(seats, seen, AWAY_MS, 0, 0)).toEqual([null, null, 'away', null]);
    expect(presenceBySeat(seats, seen, LOST_MS, 2, 0)).toEqual(['lost', null, null, null]);
    // not seen yet: counted from `sinceMs` (when this device started watching)
    expect(presenceBySeat(seats, {}, 1000, 0, 0)).toEqual([null, null, 'here', null]);
  });
});

describe('dropouts', () => {
  const seats = buildSeats('four', host, [a, b, c], 'a');
  it('a lost guest seat is replaced; one already replaced is not listed again', () => {
    expect(seatsLost(seats, [null, 'lost', 'here', 'away'], [])).toEqual([1]);
    expect(seatsLost(seats, [null, 'lost', 'here', 'away'], [1])).toEqual([]);
  });
  it('a replaced guest who is back gets the seat only at the start of a round', () => {
    const g = newGame(9);
    expect(seatsBack([1, 3], [null, 'here', 'here', 'away'], g)).toEqual([1]);
    const g1 = apply(g, { type: 'exchange', seat: 1, cardId: g.hands[1][0].id });
    expect(seatsBack([1], [null, 'here', 'here', 'here'], g1)).toEqual([]); // the computer already gave
    expect(seatsBack([1], [null, 'here', 'here', 'here'], afterExchange(g))).toEqual([]); // mid-round
  });
});

describe('isStoredLive', () => {
  const seats = buildSeats('with', host, [a]);
  it('accepts a guest record and a host record (with or without a game)', () => {
    expect(isStoredLive({ tableId: 't', role: 'guest' })).toBe(true);
    expect(isStoredLive({ tableId: 't', role: 'host', mode: 'with', seats, replaced: [], game: null })).toBe(true);
    expect(isStoredLive({ tableId: 't', role: 'host', mode: 'with', seats, replaced: [2], game: newGame(1) })).toBe(true);
  });
  it('refuses anything else', () => {
    expect(isStoredLive({ tableId: '', role: 'guest' })).toBe(false);
    expect(isStoredLive({ tableId: 't', role: 'host', mode: 'solo', seats, replaced: [], game: null })).toBe(false);
    expect(isStoredLive({ tableId: 't', role: 'host', mode: 'with', seats: [], replaced: [], game: null })).toBe(false);
    expect(isStoredLive({ tableId: 't', role: 'host', mode: 'with', seats, replaced: [0], game: null })).toBe(false);
    expect(isStoredLive({ tableId: 't', role: 'host', mode: 'with', seats, replaced: [], game: { x: 1 } })).toBe(false);
    expect(isStoredLive('x')).toBe(false);
  });
});

describe('firstLegalAction', () => {
  it('exchange: the first card; play: the first legal move, else a discard', () => {
    const g = newGame(13);
    expect(firstLegalAction(g, 1)).toEqual({ type: 'exchange', seat: 1, cardId: g.hands[1][0].id });
    const play = afterExchange(g);
    const a = firstLegalAction(play, play.turn);
    expect(a).not.toBeNull();
    expect(legalPlays(play, play.turn).length ? a?.type : 'discard').toBe(a?.type);
    const other = ([0, 1, 2, 3] as Seat[]).find(s => s !== play.turn)!;
    expect(firstLegalAction(play, other)).toBeNull();
    expect(firstLegalAction({ ...g, given: [1, 2, 3, 4] }, 1)).toBeNull();
  });
});

describe('clock gap / table gone', () => {
  it('a long gap between ticks means the device slept', () => {
    expect(isClockGap(0, CLOCK_GAP_MS)).toBe(false);
    expect(isClockGap(0, CLOCK_GAP_MS + 1)).toBe(true);
  });
  it('the table counts as gone only after the grace period', () => {
    expect(tableGoneTooLong(null, 1e9)).toBe(false);
    expect(tableGoneTooLong(0, TABLE_GONE_GRACE_MS)).toBe(false);
    expect(tableGoneTooLong(0, TABLE_GONE_GRACE_MS + 1)).toBe(true);
  });
});

describe('fix round 1', () => {
  it('clears a pending move only when it is still the one answered', () => {
    expect(actionAnswered({ id: 'a' }, 'a')).toBe(true);
    // the guest already sent its next move: it must stay
    expect(actionAnswered({ id: 'b' }, 'a')).toBe(false);
    expect(actionAnswered(undefined, 'a')).toBe(false);
  });

  it('declares the host lost only with fresh server-confirmed data while online', () => {
    expect(mayDeclareHostLost(1000, 1000 + SERVER_FRESH_MS, true)).toBe(true);
    expect(mayDeclareHostLost(1000, 1000 + SERVER_FRESH_MS + 1, true)).toBe(false);
    expect(mayDeclareHostLost(1000, 1000, false)).toBe(false);
    expect(mayDeclareHostLost(null, 1000, true)).toBe(false);
  });

  it('pushes the hand TTL per seat', () => {
    const pushed = new Map<Seat, number>([[1, 0], [2, TABLE_TTL_MS / 2]]);
    expect(handsTtlDue(pushed, TABLE_TTL_MS / 2)).toEqual([1]);
    expect(handsTtlDue(pushed, TABLE_TTL_MS)).toEqual([1, 2]);
    expect(handsTtlDue(new Map(), TABLE_TTL_MS)).toEqual([]);
  });
});

describe('sentMoveAnswered', () => {
  const s = newGame(11);
  const sent = toPublicState(s);

  it('keeps the lock for a table write that does not answer the move (a computer gives in the exchange)', () => {
    const cpu = apply(s, { type: 'exchange', seat: 1, cardId: s.hands[1][0].id });
    expect(sentMoveAnswered(sent, toPublicState(cpu), 2, false)).toBe(false);
    expect(sentMoveAnswered(sent, sent, 2, false)).toBe(false);
    expect(sentMoveAnswered(sent, null, 2, false)).toBe(false);
  });

  it('frees it once the own card is given, the turn or the round moved on', () => {
    const given = apply(s, { type: 'exchange', seat: 2, cardId: s.hands[2][0].id });
    expect(sentMoveAnswered(sent, toPublicState(given), 2, false)).toBe(true);
    const play = toPublicState(afterExchange(s));
    const moved = { ...play, turn: ((play.turn + 1) % 4) as Seat };
    expect(sentMoveAnswered(play, moved, play.turn, false)).toBe(true);
    expect(sentMoveAnswered(play, { ...play, round: play.round + 1 }, play.turn, false)).toBe(true);
  });

  it('frees it when the host deleted the pending move (applied or refused)', () => {
    expect(sentMoveAnswered(sent, sent, 2, true)).toBe(true);
  });
});
