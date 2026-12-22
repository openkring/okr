import { describe, expect, it } from 'vitest';

import { CategoryListModel } from '@okr/shared-models';

import { offeredSectionTypes } from './section-type-blocks.util';

const cat = { name: 'section_type', items: [{ name: 'article' }, { name: 'vector' }] } as unknown as CategoryListModel;

describe('offeredSectionTypes', () => {
  it('keeps vector while vectordraw is on (same object)', () => {
    expect(offeredSectionTypes(cat, (id) => id === 'vectordraw')).toBe(cat);
  });

  it('leaves vector out while vectordraw is off', () => {
    expect(offeredSectionTypes(cat, () => false).items.map((i) => i.name)).toEqual(['article']);
  });
});
