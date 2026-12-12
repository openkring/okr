import { describe, expect, it } from 'vitest';

import { FolderModel } from '@okr/shared-models';

import { folderValidations } from './folder.validations';

function sortOrderErrors(sortOrder: unknown): string[] {
  const folder = new FolderModel('tenant1');
  folder.name = 'Ordner';
  folder.title = 'Ordner';
  (folder as { sortOrder?: unknown }).sortOrder = sortOrder;
  return folderValidations(folder, '', '').getErrors('sortOrder');
}

describe('folderValidations sortOrder', () => {
  it('valid for sortOrder undefined', () => {
    expect(sortOrderErrors(undefined)).toEqual([]);
  });
  it('valid for 0 and -5 and 9999', () => {
    expect(sortOrderErrors(0)).toEqual([]);
    expect(sortOrderErrors(-5)).toEqual([]);
    expect(sortOrderErrors(9999)).toEqual([]);
    expect(sortOrderErrors(-9999)).toEqual([]);
  });
  it('invalid for 1.5', () => {
    expect(sortOrderErrors(1.5).length).toBeGreaterThan(0);
  });
  it('invalid for 10000 and -10000', () => {
    expect(sortOrderErrors(10000).length).toBeGreaterThan(0);
    expect(sortOrderErrors(-10000).length).toBeGreaterThan(0);
  });
});
