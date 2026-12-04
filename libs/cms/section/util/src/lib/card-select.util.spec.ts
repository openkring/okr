import { describe, expect, it } from 'vitest';

import { getCardIcon, sortByLabel } from './card-select.util';

describe('sortByLabel', () => {
  const items = [{ name: 'counter' }, { name: 'album' }, { name: 'contact' }, { name: 'events' }];

  it('sorts by the translated label, not by the key', () => {
    const labels = { counter: 'Zähler', album: 'Album', contact: 'Kontakt', events: 'Anlässe' };
    expect(sortByLabel(items, labels, 'de').map(e => e.label)).toEqual(['Album', 'Anlässe', 'Kontakt', 'Zähler']);
  });

  it('ignores case and accents', () => {
    const labels = { counter: 'éclair', album: 'Echo', contact: 'delta', events: 'Fox' };
    expect(sortByLabel(items, labels, 'fr').map(e => e.item.name)).toEqual(['contact', 'album', 'counter', 'events']);
  });

  it('falls back to the name while a label is missing', () => {
    const sorted = sortByLabel(items, { counter: 'Zähler' }, 'de');
    expect(sorted.map(e => e.label)).toEqual(['album', 'contact', 'events', 'Zähler']);
  });

  it('does not mutate the input', () => {
    sortByLabel(items, {}, 'de');
    expect(items[0].name).toBe('counter');
  });
});

describe('getCardIcon', () => {
  it('maps section types without a picture to a normal icon', () => {
    expect(getCardIcon('files', 'section')).toEqual({ name: 'documents', set: 'icons' });
    expect(getCardIcon('marketplace', 'section')).toEqual({ name: 'transfer', set: 'icons' });
    expect(getCardIcon('uhu-library', 'section')).toEqual({ name: 'library', set: 'icons' });
  });

  it('keeps the section picture of other types', () => {
    expect(getCardIcon('article', 'section')).toEqual({ name: 'article', set: 'section' });
  });

  it('leaves other sets untouched', () => {
    expect(getCardIcon('files', 'page')).toEqual({ name: 'files', set: 'page' });
  });
});
