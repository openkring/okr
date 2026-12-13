import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { apply, newGame } from './kringdog.engine';
import { isKringDogState } from './kringdog.guards';
import { KRINGDOG_GAME_KEY, readGame, writeGame } from './kringdog.storage';

function midExchange() {
  const s = newGame(7);
  const seat = s.turn;
  return apply(s, { type: 'exchange', seat, cardId: s.hands[seat][0].id });
}

describe('isKringDogState', () => {
  it('accepts a mid-exchange state after a JSON round trip', () => {
    const s = midExchange();
    expect(s.given.some(g => g !== null)).toBe(true);
    expect(isKringDogState(JSON.parse(JSON.stringify(s)))).toBe(true);
  });

  it('accepts a state in the play phase', () => {
    const s = newGame(3);
    expect(isKringDogState({ ...s, phase: 'play' })).toBe(true);
  });

  it('rejects null, an empty object and wrong shapes', () => {
    const s = newGame(1);
    expect(isKringDogState(null)).toBe(false);
    expect(isKringDogState({})).toBe(false);
    expect(isKringDogState({ ...s, hands: [...s.hands, s.hands[0]] })).toBe(false);
    expect(isKringDogState({ ...s, hands: [[], [], [], [{ rank: 'Z' }]] })).toBe(false);
    expect(isKringDogState({ ...s, marbles: s.marbles.slice(1) })).toBe(false);
    expect(isKringDogState({ ...s, marbles: s.marbles.map((m, i) => (i === 0 ? { ...m, pos: { at: 'moon' } } : m)) })).toBe(false);
    expect(isKringDogState({ ...s, phase: 'lunch' })).toBe(false);
    expect(isKringDogState({ ...s, given: [null] })).toBe(false);
    expect(isKringDogState({ ...s, folded: [false] })).toBe(false);
    expect(isKringDogState({ ...s, winner: 2 })).toBe(false);
    expect(isKringDogState({ ...s, round: 'x' })).toBe(false);
  });
});

describe('readGame / writeGame', () => {
  beforeEach(() => localStorage.clear());

  it('round-trips a mid-exchange state', () => {
    const s = midExchange();
    writeGame('u1', s);
    expect(readGame('u1')).toEqual(s);
    expect(readGame('u2')).toBeNull();
  });

  it('returns null for corrupt JSON or a failed guard', () => {
    localStorage.setItem(KRINGDOG_GAME_KEY('u1'), '{not json');
    expect(readGame('u1')).toBeNull();
    localStorage.setItem(KRINGDOG_GAME_KEY('u1'), JSON.stringify({ phase: 'play' }));
    expect(readGame('u1')).toBeNull();
  });

  it('removes the key when written with null', () => {
    writeGame('u1', newGame(1));
    writeGame('u1', null);
    expect(localStorage.getItem(KRINGDOG_GAME_KEY('u1'))).toBeNull();
  });

  describe('without localStorage', () => {
    afterEach(() => vi.unstubAllGlobals());

    it('reads null and writes without throwing', () => {
      vi.stubGlobal('localStorage', undefined);
      expect(readGame('u1')).toBeNull();
      expect(() => writeGame('u1', newGame(1))).not.toThrow();
      expect(() => writeGame('u1', null)).not.toThrow();
    });
  });
});
