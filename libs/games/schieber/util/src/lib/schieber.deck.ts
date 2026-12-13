import { Card, TrumpMode } from './schieber.cards';
import { SCHIEBER_I18N_KEYS } from './schieber-i18n';

/**
 * The two card faces a person can play Schieber with: `de` the German-Swiss deck (Schellen, Schilten,
 * Eicheln, Rosen), `fr` the French deck (Ecken, Schaufel, Kreuz, Herz). Only the look changes: the game
 * keeps its German suit ids, the French suits map onto them the way Swiss players count them.
 */
export type CardDeck = 'de' | 'fr';
export const CARD_DECKS: readonly CardDeck[] = ['de', 'fr'];
export const DEFAULT_CARD_DECK: CardDeck = 'de';

/** localStorage key of the chosen deck; one per device, not per user. */
export const SCHIEBER_DECK_KEY = 'schieber.deck';

export const isCardDeck = (v: unknown): v is CardDeck => v === 'de' || v === 'fr';

/**
 * Storage path of a card face, below the imgix base url: `games/schieber/<deck>/<suit>-<rank>.webp`
 * (uploaded with `scripts/upload-schieber-cards.mjs`).
 */
export function cardImagePath(deck: CardDeck, card: Card): string {
  return `games/schieber/${deck}/${card.suit}-${card.rank}.webp`;
}

export function cardImageUrl(imgixBaseUrl: string, deck: CardDeck, card: Card): string {
  return `${imgixBaseUrl}/${cardImagePath(deck, card)}`;
}

/** The i18n key of a trump's name as the chosen deck calls it (Obenabe/Undenufe are the same in both). */
export function trumpI18nKey(mode: TrumpMode, deck: CardDeck): keyof typeof SCHIEBER_I18N_KEYS {
  if (deck === 'fr' && mode !== 'obenabe' && mode !== 'undenufe') return `trump_fr_${mode}`;
  return `trump_${mode}`;
}

/** The stored deck, or the default when none is stored, storage is blocked or the value is foreign. */
export function readCardDeck(): CardDeck {
  try {
    const v = globalThis.localStorage?.getItem(SCHIEBER_DECK_KEY);
    return isCardDeck(v) ? v : DEFAULT_CARD_DECK;
  } catch {
    return DEFAULT_CARD_DECK;
  }
}

export function writeCardDeck(deck: CardDeck): void {
  try {
    globalThis.localStorage?.setItem(SCHIEBER_DECK_KEY, deck);
  } catch {
    // a blocked storage only forgets the choice on reload
  }
}
