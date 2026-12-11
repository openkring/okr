import { describe, expect, it } from 'vitest';

import { SECTION_FACTS_MAX, SectionFact } from '@okr/shared-models';

import { addChip, addFact, moveFact, removeFact, updateFact } from './facts.util';
import { TILE_CHIP_LENGTH, TILE_CHIPS_MAX } from './tile.validations';

const f = (label: string, value = 'v'): SectionFact => ({ label, value });

describe('facts list helpers', () => {
  it('adds an empty fact at the end, up to the maximum', () => {
    expect(addFact([f('a')])).toEqual([f('a'), { label: '', value: '' }]);
    const full = Array.from({ length: SECTION_FACTS_MAX }, (_, i) => f(`L${i}`));
    expect(addFact(full)).toBe(full);
  });

  it('removes a fact by index', () => {
    expect(removeFact([f('a'), f('b'), f('c')], 1).map((x) => x.label)).toEqual(['a', 'c']);
  });

  it('moves a fact up or down and stops at the ends', () => {
    const list = [f('a'), f('b'), f('c')];
    expect(moveFact(list, 1, -1).map((x) => x.label)).toEqual(['b', 'a', 'c']);
    expect(moveFact(list, 1, 1).map((x) => x.label)).toEqual(['a', 'c', 'b']);
    expect(moveFact(list, 0, -1)).toBe(list);
    expect(moveFact(list, 2, 1)).toBe(list);
  });

  it('patches one fact and keeps the rest', () => {
    const list = [f('a'), f('b')];
    const next = updateFact(list, 1, { emphasis: true });
    expect(next[1]).toEqual({ label: 'b', value: 'v', emphasis: true });
    expect(next[0]).toBe(list[0]);
  });

  it('drops the emphasis key again when it is switched off', () => {
    const next = updateFact([{ label: 'a', value: 'v', emphasis: true }], 0, { emphasis: false });
    expect('emphasis' in next[0]).toBe(false);
  });
});

describe('addChip', () => {
  it('trims and appends a tag', () => {
    expect(addChip(['a'], '  b ')).toEqual(['a', 'b']);
    expect(addChip(undefined, 'x')).toEqual(['x']);
  });

  it('ignores an empty or duplicate tag', () => {
    const list = ['a'];
    expect(addChip(list, '   ')).toBe(list);
    expect(addChip(list, 'a')).toBe(list);
  });

  it('refuses a tag that is too long or one beyond the maximum', () => {
    const list = ['a'];
    expect(addChip(list, 'x'.repeat(TILE_CHIP_LENGTH + 1))).toBe(list);
    const full = Array.from({ length: TILE_CHIPS_MAX }, (_, i) => `c${i}`);
    expect(addChip(full, 'new')).toBe(full);
  });
});
