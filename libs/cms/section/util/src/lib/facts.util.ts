import { SECTION_FACTS_MAX, SectionFact, TILE_CHIPS_MAX } from '@okr/shared-models';

import { TILE_CHIP_LENGTH } from './tile.validations';

/** The list with one empty fact added at the end; unchanged once SECTION_FACTS_MAX is reached. */
export function addFact(facts: SectionFact[]): SectionFact[] {
  return facts.length >= SECTION_FACTS_MAX ? facts : [...facts, { label: '', value: '' }];
}

/** The list without the fact at `index`. */
export function removeFact(facts: SectionFact[], index: number): SectionFact[] {
  return facts.filter((_, i) => i !== index);
}

/** The list with the fact at `index` moved by `delta` places (-1 up, +1 down); unchanged at the ends. */
export function moveFact(facts: SectionFact[], index: number, delta: -1 | 1): SectionFact[] {
  const target = index + delta;
  if (index < 0 || index >= facts.length || target < 0 || target >= facts.length) return facts;
  const next = [...facts];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

/** The list with `patch` applied to the fact at `index`; `emphasis: false` removes the key (absent = off). */
export function updateFact(facts: SectionFact[], index: number, patch: Partial<SectionFact>): SectionFact[] {
  return facts.map((fact, i) => {
    if (i !== index) return fact;
    const { emphasis, ...rest } = { ...fact, ...patch };
    return emphasis ? { ...rest, emphasis: true } : rest;
  });
}

/**
 * The tags with `chip` appended. A blank or duplicate tag, one over TILE_CHIP_LENGTH, or one beyond TILE_CHIPS_MAX
 * leaves the list as it is (the editor limits typing and the add button the same way; the suite is the backstop).
 */
export function addChip(chips: string[] | undefined, chip: string): string[] {
  const list = chips ?? [];
  const value = chip.trim();
  if (!value || value.length > TILE_CHIP_LENGTH || list.length >= TILE_CHIPS_MAX || list.includes(value)) return list;
  return [...list, value];
}
