import { CategoryListModel } from '@okr/shared-models';
import { describe, expect, it } from 'vitest';
import { offeredDocumentTypes } from './document-types.util';

function category(...names: string[]): CategoryListModel {
  const cat = new CategoryListModel('t1');
  cat.name = 'document_type';
  cat.items = names.map(name => ({ name }) as CategoryListModel['items'][number]);
  return cat;
}

describe('offeredDocumentTypes', () => {
  it('keeps drawing while vectordraw is on', () => {
    const cat = category('doc', 'drawing');
    expect(offeredDocumentTypes(cat, id => id === 'vectordraw')).toBe(cat);
  });

  it('leaves drawing out while vectordraw is off', () => {
    const result = offeredDocumentTypes(category('doc', 'drawing', 'other'), () => false);
    expect(result.items.map(i => i.name)).toEqual(['doc', 'other']);
  });

  it('does not change the input category', () => {
    const cat = category('doc', 'drawing');
    offeredDocumentTypes(cat, () => false);
    expect(cat.items.map(i => i.name)).toEqual(['doc', 'drawing']);
  });

  it('returns the category itself when it has no block-bound type', () => {
    const cat = category('doc', 'hr');
    expect(offeredDocumentTypes(cat, () => false)).toBe(cat);
  });

  it('copes with a category without items', () => {
    const cat = new CategoryListModel('t1');
    expect(offeredDocumentTypes(cat, () => false).items).toEqual([]);
  });
});
