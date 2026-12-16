import { describe, expect, it } from 'vitest';

import { hasSourceBlock, upsertSourceBlock } from './web-extract-notes';

const URL_A = 'https://example.org';

describe('upsertSourceBlock', () => {
  it('starts empty notes with the block', () => {
    expect(upsertSourceBlock('', URL_A, '16.12.2026', 'Ein Verein.')).toBe('Quelle: https://example.org, 16.12.2026\nEin Verein.');
  });

  it('appends after existing text', () => {
    expect(upsertSourceBlock('Eigene Notiz', URL_A, '16.12.2026', 'Ein Verein.'))
      .toBe('Eigene Notiz\n\nQuelle: https://example.org, 16.12.2026\nEin Verein.');
  });

  it('replaces only its own block', () => {
    const before = 'Oben\n\nQuelle: https://example.org, 01.01.2026\nAlt.\nDirekt darunter\n\nQuelle: https://example.org/a, 01.01.2026\nAnders.';
    expect(upsertSourceBlock(before, URL_A, '16.12.2026', 'Neu.'))
      .toBe('Oben\n\nQuelle: https://example.org, 16.12.2026\nNeu.\nDirekt darunter\n\nQuelle: https://example.org/a, 01.01.2026\nAnders.');
  });

  it('keeps the summary on one line', () => {
    expect(upsertSourceBlock('', URL_A, '16.12.2026', 'Eins.\nZwei.')).toContain('\nEins. Zwei.');
  });

  it('changes nothing without a summary', () => {
    expect(upsertSourceBlock('Notiz', URL_A, '16.12.2026', ' ')).toBe('Notiz');
  });
});

describe('hasSourceBlock', () => {
  it('knows its own unchanged summary', () => {
    const notes = upsertSourceBlock('Notiz', URL_A, '01.01.2026', 'Ein Verein.');
    expect(hasSourceBlock(notes, URL_A, 'Ein Verein.')).toBe(true);
    expect(hasSourceBlock(notes, URL_A, 'Anders.')).toBe(false);
  });
});
