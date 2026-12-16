import { describe, expect, it } from 'vitest';

import { toPersonalRelDraft } from './web-extract-relation';

describe('toPersonalRelDraft', () => {
  it.each([
    ['Ehefrau', 'husband', false],
    ['Lebensgefährtin', 'partner', false],
    ['Tochter', 'parentChild', false],
    ['Vater', 'parentChild', true],
    ['Bruder', 'sibling', false],
    ['Nichte', 'related', false],
    ['Großmutter', 'related', false],
  ])('%s → %s', (word, type, relativeIsParent) => {
    expect(toPersonalRelDraft(word)).toMatchObject({ type, relativeIsParent });
  });

  it('keeps an unknown word as the label of a custom relation', () => {
    expect(toPersonalRelDraft('Trauzeuge')).toEqual({ type: 'custom', label: 'Trauzeuge', relativeIsParent: false });
  });
});
