import { describe, expect, it } from 'vitest';

import { Card, Rank, Suit, TrumpMode, cardId, fullDeck } from './schieber.cards';
import { TRUMP_MULTIPLIER, beats, cardPoints, legalCards, trickWinner } from './schieber.rules';

const c = (suit: Suit, rank: Rank): Card => ({ suit, rank });
const ids = (cards: Card[]) => cards.map(cardId).sort();
const sum = (trump: TrumpMode) => fullDeck().reduce((s, card) => s + cardPoints(card, trump), 0);

describe('cardPoints', () => {
  it('adds up to 152 per deck in every mode', () => {
    expect(sum('rosen')).toBe(152);
    expect(sum('obenabe')).toBe(152);
    expect(sum('undenufe')).toBe(152);
  });

  it('values the trump Under 20 and the trump 9 14', () => {
    expect(cardPoints(c('eicheln', 11), 'eicheln')).toBe(20);
    expect(cardPoints(c('eicheln', 9), 'eicheln')).toBe(14);
    expect(cardPoints(c('rosen', 11), 'eicheln')).toBe(2);
  });

  it('values the 8 in obenabe and the 6 in undenufe', () => {
    expect(cardPoints(c('rosen', 8), 'obenabe')).toBe(8);
    expect(cardPoints(c('rosen', 6), 'undenufe')).toBe(11);
    expect(cardPoints(c('rosen', 14), 'undenufe')).toBe(0);
  });
});

describe('multipliers', () => {
  it('follows the club setting', () => {
    expect(TRUMP_MULTIPLIER).toEqual({ eicheln: 1, rosen: 1, schellen: 2, schilten: 2, obenabe: 3, undenufe: 3 });
  });
});

describe('trickWinner', () => {
  it('lets the trump Under beat the trump 9 and a led Ass', () => {
    const trick = [
      { seat: 0 as const, card: c('rosen', 14) },
      { seat: 1 as const, card: c('eicheln', 9) },
      { seat: 2 as const, card: c('eicheln', 11) },
      { seat: 3 as const, card: c('rosen', 13) },
    ];
    expect(trickWinner(trick, 'eicheln')).toBe(2);
  });

  it('never lets an off-suit Ass beat the led suit without trump', () => {
    expect(beats(c('schilten', 14), c('rosen', 6), 'rosen', 'obenabe')).toBe(false);
    expect(beats(c('schilten', 14), c('rosen', 6), 'rosen', 'eicheln')).toBe(false);
  });

  it('ranks low over high in undenufe', () => {
    expect(beats(c('rosen', 6), c('rosen', 7), 'rosen', 'undenufe')).toBe(true);
    expect(beats(c('rosen', 14), c('rosen', 7), 'rosen', 'undenufe')).toBe(false);
  });
});

describe('legalCards', () => {
  it('allows the whole hand when leading', () => {
    const hand = [c('rosen', 6), c('eicheln', 7)];
    expect(ids(legalCards(hand, [], 'schellen'))).toEqual(ids(hand));
  });

  it('requires following suit, but lets you trump instead', () => {
    const hand = [c('rosen', 6), c('schellen', 7), c('eicheln', 8)];
    const trick = [{ seat: 0 as const, card: c('rosen', 14) }];
    expect(ids(legalCards(hand, trick, 'schellen'))).toEqual(ids([c('rosen', 6), c('schellen', 7)]));
  });

  it('forbids under-trumping while a non-trump card is left', () => {
    const hand = [c('eicheln', 6), c('schellen', 7)];
    const trick = [{ seat: 1 as const, card: c('rosen', 14) }, { seat: 2 as const, card: c('schellen', 12) }];
    expect(ids(legalCards(hand, trick, 'schellen'))).toEqual(['eicheln-6']);
  });

  it('allows under-trumping with an all-trump hand', () => {
    const hand = [c('schellen', 7), c('schellen', 8)];
    const trick = [{ seat: 1 as const, card: c('rosen', 14) }, { seat: 2 as const, card: c('schellen', 12) }];
    expect(ids(legalCards(hand, trick, 'schellen'))).toEqual(ids(hand));
  });

  it('never forces the Puur when trump is led', () => {
    const hand = [c('eicheln', 11), c('rosen', 6)];
    const trick = [{ seat: 0 as const, card: c('eicheln', 6) }];
    expect(ids(legalCards(hand, trick, 'eicheln'))).toEqual(ids(hand));
  });

  it('requires following trump when trump is led and more than the Puur is held', () => {
    const hand = [c('eicheln', 11), c('eicheln', 7), c('rosen', 6)];
    const trick = [{ seat: 0 as const, card: c('eicheln', 6) }];
    expect(ids(legalCards(hand, trick, 'eicheln'))).toEqual(ids([c('eicheln', 11), c('eicheln', 7)]));
  });

  it('lets you play anything when you cannot follow in obenabe', () => {
    const hand = [c('eicheln', 6), c('schellen', 7)];
    const trick = [{ seat: 0 as const, card: c('rosen', 14) }];
    expect(ids(legalCards(hand, trick, 'obenabe'))).toEqual(ids(hand));
  });
});
