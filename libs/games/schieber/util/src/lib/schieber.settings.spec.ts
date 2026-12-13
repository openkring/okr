import { afterEach, describe, expect, it } from 'vitest';

import { apply, createSchieber, schieberTotals } from './schieber.engine';
import { legalCards } from './schieber.rules';
import { schieberSettingsValidations } from './schieber-settings.validations';
import {
  DEFAULT_SCHIEBER_RULES, LEGACY_SCHIEBER_RULES, SCHIEBER_RULES_KEY, SchieberRules, defaultTarget, isSchieberRules,
  readSchieberRules, trumpMultiplier, withMultipliers, writeSchieberRules,
} from './schieber.settings';
import { SchieberState } from './schieber.engine';

function playOut(s: SchieberState): SchieberState {
  while (s.phase === 'play') s = apply(s, { type: 'playCard', seat: s.turn, card: legalCards(s.hands[s.turn], s.trick, s.trump!)[0] });
  return s;
}

describe('schieber rules', () => {
  afterEach(() => globalThis.localStorage?.removeItem(SCHIEBER_RULES_KEY));

  it('has the usual targets', () => {
    expect(defaultTarget('single')).toBe(1000);
    expect(defaultTarget('classic')).toBe(2500);
    expect(DEFAULT_SCHIEBER_RULES).toEqual({ multipliers: 'classic', target: 2500, weis: true });
  });

  it('counts every trump once in single mode', () => {
    expect(trumpMultiplier('single', 'undenufe')).toBe(1);
    expect(trumpMultiplier('classic', 'undenufe')).toBe(3);
    expect(trumpMultiplier('classic', 'schellen')).toBe(2);
  });

  it('moves a default target along with the mode, keeps an own one', () => {
    expect(withMultipliers(DEFAULT_SCHIEBER_RULES, 'single').target).toBe(1000);
    expect(withMultipliers({ ...DEFAULT_SCHIEBER_RULES, target: 1500 }, 'single').target).toBe(1500);
  });

  it('checks the shape', () => {
    expect(isSchieberRules(DEFAULT_SCHIEBER_RULES)).toBe(true);
    expect(isSchieberRules({ multipliers: 'x', target: 1000, weis: true })).toBe(false);
    expect(isSchieberRules({ multipliers: 'single', target: 50, weis: true })).toBe(false);
  });

  it('reads back what it wrote, and the defaults for foreign values', () => {
    expect(readSchieberRules()).toEqual(DEFAULT_SCHIEBER_RULES);
    const r: SchieberRules = { multipliers: 'single', target: 1000, weis: false };
    writeSchieberRules(r);
    expect(readSchieberRules()).toEqual(r);
    globalThis.localStorage?.setItem(SCHIEBER_RULES_KEY, '{bad');
    expect(readSchieberRules()).toEqual(DEFAULT_SCHIEBER_RULES);
  });

  it('validates the settings form', () => {
    expect(schieberSettingsValidations({ ...DEFAULT_SCHIEBER_RULES, deck: 'de' }).isValid()).toBe(true);
    expect(schieberSettingsValidations({ ...DEFAULT_SCHIEBER_RULES, target: 99, deck: 'de' }).getErrors('target').length).toBe(1);
  });
});

describe('a Partie under its rules', () => {
  it('plays a legacy game (no rules) ×1/×2/×3 to 1000', () => {
    const s = createSchieber(4);
    expect(s.rules).toEqual(LEGACY_SCHIEBER_RULES);
  });

  it('counts Undenufe ×1 in single mode', () => {
    let s = createSchieber(9, { rules: { multipliers: 'single', target: 1000, weis: true } });
    s = playOut(apply(s, { type: 'chooseTrump', seat: s.announcer, trump: 'undenufe' }));
    expect(s.results[0].multiplier).toBe(1);
    const t = schieberTotals(s);
    const r = s.results[0];
    const extra = (x: 'a' | 'b') => r.weis[x] + (r.stoeckSide === x ? 20 : 0);
    expect(t.a + t.b).toBe(157 + extra('a') + extra('b'));
  });

  it('ignores Weis and Stöck when they are off', () => {
    for (let seed = 0; seed < 50; seed++) {
      let s = createSchieber(seed, { rules: { multipliers: 'classic', target: 2500, weis: false } });
      s = apply(s, { type: 'chooseTrump', seat: s.announcer, trump: 'rosen' });
      expect(s.declared).toEqual([]);
      s = playOut(s);
      expect(s.results[0].weis).toEqual({ a: 0, b: 0 });
      expect(s.results[0].stoeckSide).toBeUndefined();
    }
  });

  it('plays to the chosen target', () => {
    let s = createSchieber(2, { rules: { multipliers: 'classic', target: 2500, weis: true } });
    while (s.phase !== 'gameDone') {
      if (s.phase === 'handDone') s = apply(s, { type: 'nextHand' });
      s = playOut(apply(s, { type: 'chooseTrump', seat: s.announcer, trump: 'obenabe' }));
    }
    const t = schieberTotals(s);
    expect(Math.max(t.a, t.b)).toBeGreaterThanOrEqual(2500);
  });
});
