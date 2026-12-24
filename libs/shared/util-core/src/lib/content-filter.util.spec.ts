import { containsBlockedWord } from './content-filter.util';

describe('containsBlockedWord', () => {
  it('finds a blocked word regardless of case and punctuation', () => {
    expect(containsBlockedWord('Du ARSCHLOCH!')).toBe(true);
    expect(containsBlockedWord('what the fuck?')).toBe(true);
    expect(containsBlockedWord('enculé,va')).toBe(true);
  });

  it('matches whole words only', () => {
    expect(containsBlockedWord('Das Computerprogramm läuft in Scunthorpe.')).toBe(false);
    expect(containsBlockedWord('Die Disputation war lang.')).toBe(false);
  });

  it('lets ordinary text pass', () => {
    expect(containsBlockedWord('Morgen um 18 Uhr Training, wer kommt?')).toBe(false);
    expect(containsBlockedWord('')).toBe(false);
  });
});
