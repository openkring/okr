import { describe, expect, it } from 'vitest';

import { collectDates } from './page-date.util';

describe('collectDates', () => {
  it.each([
    ['geboren am 14.3.1982', '19820314'], ['14. 03. 1982', '19820314'], ['"birthdate":"1982-03-14"', '19820314'], ['14. marz 1982', '19820314'],
    ['ne le 1er juillet 1975', '19750701'], ['le 2 juin 1975', '19750602'], ['nato il 5 gennaio 1960', '19600105'], ['march 14, 1982', '19820314'],
    ['14th of march 1982', '19820314'], ['14 de marzo de 1982', '19820314'], ['14. dez. 1982', '19821214'],
  ])('finds %s', (text, date) => expect([...collectDates(text)]).toEqual([date]));

  it('reads a date with slashes both ways', () => expect([...collectDates('03/04/1980')].sort()).toEqual(['19800304', '19800403']));
  it.each(['gegrundet 1975', 'marz 1982', '31.2.1982', '12 personen 1982', 'tel. 044 211 1982'])('finds nothing in «%s»', (text) => {
    expect(collectDates(text).size).toBe(0);
  });
});
