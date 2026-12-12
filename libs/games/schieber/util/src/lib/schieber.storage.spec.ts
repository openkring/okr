import { describe, expect, it } from 'vitest';

import { apply, createSchieber } from './schieber.engine';
import { legalCards } from './schieber.rules';
import { isSchieberState } from './schieber.storage';

describe('isSchieberState', () => {
  it('accepts a game in progress after a JSON round trip', () => {
    let s = createSchieber(1, { id: 'g', now: '20261211120000' });
    s = apply(s, { type: 'chooseTrump', seat: s.announcer, trump: 'rosen' });
    for (let i = 0; i < 5; i++) s = apply(s, { type: 'playCard', seat: s.turn, card: legalCards(s.hands[s.turn], s.trick, 'rosen')[0] });
    expect(isSchieberState(JSON.parse(JSON.stringify(s)))).toBe(true);
  });

  it('rejects null, an empty object and a state with the wrong number of hands', () => {
    const s = createSchieber(1, { id: 'g' });
    expect(isSchieberState(null)).toBe(false);
    expect(isSchieberState({})).toBe(false);
    expect(isSchieberState({ ...s, hands: [...s.hands, ...s.hands] })).toBe(false);
  });

  it('rejects an unknown phase or trump', () => {
    const s = createSchieber(1, { id: 'g' });
    expect(isSchieberState({ ...s, phase: 'lunch' })).toBe(false);
    expect(isSchieberState({ ...s, trump: 'herz' })).toBe(false);
  });

  it('rejects declared Weis that are not { seat, weis[] } entries', () => {
    const s = createSchieber(1, { id: 'g' });
    expect(isSchieberState({ ...s, declared: [{}] })).toBe(false);
    expect(isSchieberState({ ...s, declared: [{ seat: 0, weis: [{ kind: 'sequence', points: 'x', length: 3, top: 8 }] }] })).toBe(false);
    expect(isSchieberState({ ...s, declared: [{ seat: 7, weis: [] }] })).toBe(false);
    expect(isSchieberState({ ...s, declared: [{ seat: 0, weis: [{ kind: 'four', points: 200, length: 4, top: 11 }] }] })).toBe(true);
  });
});
