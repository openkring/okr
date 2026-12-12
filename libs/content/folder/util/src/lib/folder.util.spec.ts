import { describe, it, expect } from 'vitest';
import { FolderModel } from '@okr/shared-models';
import { clearedFolderFields, getFolderIndex, getFolderTitle, inheritMembersMayUpload, newFolderModel, groupsFolderKey } from './folder.util';

describe('getFolderTitle', () => {
  it('should return the correct translation key for create', () => {
    expect(getFolderTitle('create')).toBe('folder.operation.create.label');
  });

  it('should return the correct translation key for delete', () => {
    expect(getFolderTitle('delete')).toBe('folder.operation.delete.label');
  });
});

describe('newFolderModel', () => {
  it('should create a folder with the given tenant and name', () => {
    const folder = newFolderModel('tenant1', 'My Folder');
    expect(folder).toBeInstanceOf(FolderModel);
    expect(folder.tenants).toContain('tenant1');
    expect(folder.name).toBe('My Folder');
    expect(folder.title).toBe('My Folder');
  });

  it('should set parentKeys when provided', () => {
    const folder = newFolderModel('tenant1', 'Sub', ['parent1', 'parent2']);
    expect(folder.parents).toEqual(['parent1', 'parent2']);
  });

  it('should default to empty parents when not provided', () => {
    const folder = newFolderModel('tenant1');
    expect(folder.parents).toEqual([]);
  });

  it('keeps member uploads opt-in', () => {
    expect(newFolderModel('tenant1', 'Sub', ['parent1']).membersMayUpload).toBe(false);
    expect(newFolderModel('tenant1', 'Sub', ['parent1'], 'p1', true).membersMayUpload).toBe(true);
  });
});

describe('inheritMembersMayUpload', () => {
  const folder = (membersMayUpload: boolean) => Object.assign(new FolderModel('tenant1'), { membersMayUpload });

  it('opens a subfolder of an open folder', () => {
    expect(inheritMembersMayUpload(folder(true))).toBe(true);
  });

  it('keeps a subfolder of a closed folder closed', () => {
    expect(inheritMembersMayUpload(folder(false))).toBe(false);
  });

  it('stays closed without a parent', () => {
    expect(inheritMembersMayUpload(undefined)).toBe(false);
  });

  it('never opens a published folder', () => {
    expect(inheritMembersMayUpload(folder(true), 'public')).toBe(false);
  });
});

describe('getFolderIndex', () => {
  it('should include name in the index', () => {
    const folder = newFolderModel('tenant1', 'Reports');
    folder.description = 'Annual reports';
    const index = getFolderIndex(folder);
    expect(index).toContain('n:Reports');
    expect(index).toContain('d:Annual reports');
  });
});

describe('groupsFolderKey', () => {
  it('is per tenant and cannot be a group key of the tenant pattern <tid>_<name>', () => {
    expect(groupsFolderKey('scs')).toBe('scs-groups');
    expect(groupsFolderKey('la21staefa')).toBe('la21staefa-groups');
  });
});

describe('clearedFolderFields', () => {
  it('reports sortOrder when it is cleared (undefined or null)', () => {
    const folder = newFolderModel('tenant1', 'F');
    delete folder.sortOrder;
    expect(clearedFolderFields(folder)).toEqual(['sortOrder']);
    (folder as { sortOrder?: unknown }).sortOrder = null;
    expect(clearedFolderFields(folder)).toEqual(['sortOrder']);
  });
  it('reports nothing when sortOrder is set, including 0', () => {
    const folder = newFolderModel('tenant1', 'F');
    folder.sortOrder = 0;
    expect(clearedFolderFields(folder)).toEqual([]);
    folder.sortOrder = 5;
    expect(clearedFolderFields(folder)).toEqual([]);
  });
});
