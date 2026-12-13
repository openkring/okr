import { beforeEach, describe, expect, it } from 'vitest';

import { fullDeck } from './schieber.cards';
import { cardImagePath, cardImageUrl, readCardDeck, SCHIEBER_DECK_KEY, trumpI18nKey, writeCardDeck } from './schieber.deck';
import { SCHIEBER_I18N_KEYS } from './schieber-i18n';

describe('schieber deck', () => {
  beforeEach(() => localStorage.clear());

  it('names one image per card and deck', () => {
    expect(cardImagePath('de', { suit: 'schellen', rank: 6 })).toBe('games/schieber/de/schellen-6.webp');
    expect(cardImageUrl('https://x.imgix.net', 'fr', { suit: 'rosen', rank: 14 })).toBe('https://x.imgix.net/games/schieber/fr/rosen-14.webp');
    expect(new Set(fullDeck().map(c => cardImagePath('fr', c))).size).toBe(36);
  });

  it('defaults to the German deck and keeps the choice', () => {
    expect(readCardDeck()).toBe('de');
    writeCardDeck('fr');
    expect(readCardDeck()).toBe('fr');
    localStorage.setItem(SCHIEBER_DECK_KEY, 'tarot');
    expect(readCardDeck()).toBe('de');
  });

  it('names the trump after the deck', () => {
    expect(trumpI18nKey('rosen', 'de')).toBe('trump_rosen');
    expect(trumpI18nKey('rosen', 'fr')).toBe('trump_fr_rosen');
    expect(trumpI18nKey('obenabe', 'fr')).toBe('trump_obenabe');
    for (const m of ['schellen', 'rosen', 'schilten', 'eicheln'] as const) {
      expect(SCHIEBER_I18N_KEYS[trumpI18nKey(m, 'fr')]).toBeTruthy();
    }
  });
});
