import { describe, expect, it } from 'vitest';

import { SECTION_FACTS_MAX, TileItem } from '@okr/shared-models';
import {
  TILE_CHIP_LENGTH, TILE_CHIPS_MAX, TILE_IMAGE_URL_LENGTH, TILE_KICKER_LENGTH, TILE_LINK_LABEL_LENGTH, TILE_SUBTITLE_LENGTH, tileValidations
} from './tile.validations';

const tile = (t: Partial<TileItem>): TileItem => ({ tone: 'primary', ...t });

describe('tileValidations', () => {
  it('requires the value of a stat tile, not its title', () => {
    const r = tileValidations(tile({ title: 'x' }), 'stat');
    expect(r.hasErrors('value')).toBe(true);
    expect(r.hasErrors('title')).toBe(false);
  });

  it('requires the title of a card, not its value', () => {
    const r = tileValidations(tile({ value: '1' }), 'card');
    expect(r.hasErrors('title')).toBe(true);
    expect(r.hasErrors('value')).toBe(false);
  });

  it('accepts a complete card with icon, link text and url', () => {
    const r = tileValidations(tile({ title: 'Kurse', icon: 'rowing_2x_side_front', linkLabel: 'Los geht\'s', url: 'seite.html?key=x' }), 'card');
    expect(r.hasErrors()).toBe(false);
  });

  it('checks the url only when set', () => {
    expect(tileValidations(tile({ title: 'a', url: '' }), 'card').hasErrors('url')).toBe(false);
    expect(tileValidations(tile({ title: 'a', url: 'javascript:x' }), 'card').hasErrors('url')).toBe(true);
  });

  it('caps the link text', () => {
    const r = tileValidations(tile({ title: 'a', linkLabel: 'x'.repeat(TILE_LINK_LABEL_LENGTH + 1) }), 'card');
    expect(r.hasErrors('linkLabel')).toBe(true);
  });

  it('treats a legacy tile without tone as primary', () => {
    expect(tileValidations({ title: 'a' } as TileItem, 'card').hasErrors('tone')).toBe(false);
  });
});

describe('tileValidations color', () => {
  it('accepts an empty or hex colour and flags anything else', () => {
    expect(tileValidations({ title: 'A', tone: 'primary', color: '' }, 'card').hasErrors('color')).toBe(false);
    expect(tileValidations({ title: 'A', tone: 'primary', color: '#59A3BF' }, 'card').hasErrors('color')).toBe(false);
    expect(tileValidations({ title: 'A', tone: 'primary', color: 'blue' }, 'card').hasErrors('color')).toBe(true);
  });
});

describe('tileValidations facts, chips and detail fields (1.214)', () => {
  const fact = (label: string, value: string) => ({ label, value });
  const facts = (n: number) => Array.from({ length: n }, (_, i) => fact(`L${i}`, `V${i}`));

  it('accepts 12 facts and rejects 13', () => {
    expect(tileValidations(tile({ title: 'a', facts: facts(SECTION_FACTS_MAX) }), 'card').hasErrors('facts')).toBe(false);
    expect(tileValidations(tile({ title: 'a', facts: facts(SECTION_FACTS_MAX + 1) }), 'card').hasErrors('facts')).toBe(true);
  });

  it('requires label and value of each fact, filed under its index', () => {
    const r = tileValidations(tile({ title: 'a', facts: [fact('Sitz', 'Zürich'), fact('', 'x'), fact('y', '  ')] }), 'card');
    expect(r.hasErrors('facts[0].label')).toBe(false);
    expect(r.hasErrors('facts[1].label')).toBe(true);
    expect(r.hasErrors('facts[2].value')).toBe(true);
  });

  it('accepts 12 chips and rejects 13', () => {
    const chips = (n: number) => Array.from({ length: n }, (_, i) => `c${i}`);
    expect(tileValidations(tile({ title: 'a', chips: chips(TILE_CHIPS_MAX) }), 'card').hasErrors('chips')).toBe(false);
    expect(tileValidations(tile({ title: 'a', chips: chips(TILE_CHIPS_MAX + 1) }), 'card').hasErrors('chips')).toBe(true);
  });

  it('caps each chip at 40 characters', () => {
    const r = tileValidations(tile({ title: 'a', chips: ['ok', 'x'.repeat(TILE_CHIP_LENGTH + 1)] }), 'card');
    expect(r.hasErrors('chips[0]')).toBe(false);
    expect(r.hasErrors('chips[1]')).toBe(true);
  });

  it('caps kicker, subtitle and the dark image', () => {
    expect(tileValidations(tile({ title: 'a', kicker: 'x'.repeat(TILE_KICKER_LENGTH + 1) }), 'card').hasErrors('kicker')).toBe(true);
    expect(tileValidations(tile({ title: 'a', subtitle: 'x'.repeat(TILE_SUBTITLE_LENGTH + 1) }), 'card').hasErrors('subtitle')).toBe(true);
    expect(tileValidations(tile({ title: 'a', imageUrlDark: 'x'.repeat(TILE_IMAGE_URL_LENGTH + 1) }), 'card').hasErrors('imageUrlDark')).toBe(true);
  });

  it('accepts a tile that uses every new field', () => {
    const r = tileValidations(tile({
      title: 'Kring', kicker: '1999 bis 2014', subtitle: 'Gründer und CEO', chips: ['Strategie', 'Beratung'],
      facts: [{ label: 'Mitarbeitende', value: '**500**', emphasis: true }], wide: true, imageUrlDark: 'logo-dark.svg',
    }), 'image');
    expect(r.hasErrors()).toBe(false);
  });

  it('treats a legacy tile without the new fields as valid', () => {
    expect(tileValidations({ title: 'a' } as TileItem, 'card').hasErrors()).toBe(false);
  });
});
