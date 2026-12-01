import { describe, expect, it } from 'vitest';
import { DocumentModel } from '@okr/shared-models';

import { isLooseDocument, isRootListId, ROOT_LIST_ID } from './document-root.util';

function doc(folderKeys?: string[]): DocumentModel {
  const d = new DocumentModel('scs');
  if (folderKeys === undefined) {
    delete (d as Partial<DocumentModel>).folderKeys; // a legacy doc without the field
  } else {
    d.folderKeys = folderKeys;
  }
  return d;
}

describe('isRootListId', () => {
  it('recognises the root listId only', () => {
    expect(isRootListId(ROOT_LIST_ID)).toBe(true);
    expect(isRootListId('all')).toBe(false);
    expect(isRootListId('f:root')).toBe(false);
    expect(isRootListId(undefined)).toBe(false);
  });
});

describe('isLooseDocument', () => {
  const existing = new Set(['a', 'b']);

  it('is loose without folders', () => {
    expect(isLooseDocument(doc([]), existing)).toBe(true);
    expect(isLooseDocument(doc(), existing)).toBe(true);
  });

  it('is loose when none of its folders exists', () => {
    expect(isLooseDocument(doc(['gone']), existing)).toBe(true);
  });

  it('is not loose when one of its folders exists', () => {
    expect(isLooseDocument(doc(['gone', 'b']), existing)).toBe(false);
  });
});
