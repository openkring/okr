import { TRUMP_MULTIPLIER } from './schieber.rules';
import { TrumpMode } from './schieber.cards';
import { CardDeck, DEFAULT_CARD_DECK, isCardDeck } from './schieber.deck';

/** How the trumps count: `classic` Schellen/Schilten ×2, Obenabe/Undenufe ×3; `single` every trump ×1. */
export const MULTIPLIER_MODES = ['classic', 'single'] as const;
export type MultiplierMode = (typeof MULTIPLIER_MODES)[number];
export const isMultiplierMode = (v: unknown): v is MultiplierMode => (MULTIPLIER_MODES as readonly unknown[]).includes(v);

/** The rules a Partie is played by; fixed when it starts. */
export interface SchieberRules {
  multipliers: MultiplierMode;
  /** points a side needs to win */
  target: number;
  /** Weis and Stöck count */
  weis: boolean;
}

export const SCHIEBER_TARGET_MIN = 100;
export const SCHIEBER_TARGET_MAX = 10000;

/** The usual target: 1000 when every trump counts once, 2500 with the classic multipliers. */
export const defaultTarget = (mode: MultiplierMode): number => (mode === 'single' ? 1000 : 2500);

export const DEFAULT_SCHIEBER_RULES: SchieberRules = { multipliers: 'classic', target: defaultTarget('classic'), weis: true };
/** A game stored before the rules existed was played ×1/×2/×3 to 1000, with Weis. */
export const LEGACY_SCHIEBER_RULES: SchieberRules = { multipliers: 'classic', target: 1000, weis: true };

export const isTarget = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= SCHIEBER_TARGET_MIN && v <= SCHIEBER_TARGET_MAX;

export function isSchieberRules(v: unknown): v is SchieberRules {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Record<string, unknown>;
  return isMultiplierMode(r['multipliers']) && isTarget(r['target']) && typeof r['weis'] === 'boolean';
}

export function trumpMultiplier(mode: MultiplierMode, trump: TrumpMode): number {
  return mode === 'single' ? 1 : TRUMP_MULTIPLIER[trump];
}

/**
 * A change of the multiplier mode moves the target along while it still is the old mode's default;
 * a target of the user's own stays.
 */
export function withMultipliers(rules: SchieberRules, mode: MultiplierMode): SchieberRules {
  const target = rules.target === defaultTarget(rules.multipliers) ? defaultTarget(mode) : rules.target;
  return { ...rules, multipliers: mode, target };
}

/** Everything the settings modal edits: the rules of the next Partie and the card deck. */
export interface SchieberSettings extends SchieberRules {
  deck: CardDeck;
}

export const SCHIEBER_RULES_KEY = 'okr.schieber.rules';

/** The stored rules, or the defaults when none are stored, storage is blocked or the value is foreign. */
export function readSchieberRules(): SchieberRules {
  try {
    const raw = globalThis.localStorage?.getItem(SCHIEBER_RULES_KEY);
    const v: unknown = raw ? JSON.parse(raw) : null;
    return isSchieberRules(v) ? { multipliers: v.multipliers, target: v.target, weis: v.weis } : DEFAULT_SCHIEBER_RULES;
  } catch {
    return DEFAULT_SCHIEBER_RULES;
  }
}

export function writeSchieberRules(rules: SchieberRules): void {
  try {
    globalThis.localStorage?.setItem(SCHIEBER_RULES_KEY, JSON.stringify(rules));
  } catch {
    // a blocked storage only forgets the choice on reload
  }
}

export const toSettings = (rules: SchieberRules, deck: CardDeck): SchieberSettings => ({ ...rules, deck });
export const deckOf = (s: SchieberSettings): CardDeck => (isCardDeck(s.deck) ? s.deck : DEFAULT_CARD_DECK);
export const rulesOfSettings = (s: SchieberSettings): SchieberRules => ({ multipliers: s.multipliers, target: s.target, weis: s.weis });
export const sameRules = (x: SchieberRules, y: SchieberRules): boolean =>
  x.multipliers === y.multipliers && x.target === y.target && x.weis === y.weis;
