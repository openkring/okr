import { describe, expect, it } from 'vitest';
import { FILES_CONFIG_SHAPE, FilesConfig } from '@okr/shared-models';

import { filesConfigOf, fileViewRoleNeeded, fileViewValidations, newFileViewFormModel } from './file-view.validations';

const config: FilesConfig = {
  ...FILES_CONFIG_SHAPE, folder: 'vorstand', lockToFolder: true, types: ['protokoll'], tags: 'vorstand',
  namePattern: '*.pdf', view: 'grid', sort: 'size', sortAsc: false, mime: ['pdf'],
};

describe('newFileViewFormModel / filesConfigOf', () => {
  it('round-trips a config, keeping what the form does not show', () => {
    const model = newFileViewFormModel(config, 'Protokolle', 'main_scs');
    expect(model).toMatchObject({ title: 'Protokolle', folder: 'vorstand', grid: true, lockToFolder: true, parentMenu: 'main_scs', adminOnly: false });
    expect(filesConfigOf(model, config)).toEqual(config);
  });

  it('cleans the typed values', () => {
    const model = { ...newFileViewFormModel(config), tags: ' gv, ,vorstand ', namePattern: ' Protokoll* ', grid: false };
    const result = filesConfigOf(model, config);
    expect(result.tags).toBe('gv,vorstand');
    expect(result.namePattern).toBe('Protokoll*');
    expect(result.view).toBe('list');
  });

  it('never shares the types array with the config', () => {
    const model = newFileViewFormModel(config);
    expect(model.types).not.toBe(config.types);
    expect(filesConfigOf(model, config).types).not.toBe(model.types);
  });
});

describe('fileViewRoleNeeded', () => {
  it('gives the row to members unless restricted (Q1)', () => {
    expect(fileViewRoleNeeded({ adminOnly: false })).toBe('registered');
    expect(fileViewRoleNeeded({ adminOnly: true })).toBe('contentAdmin');
  });
});

describe('fileViewValidations', () => {
  const valid = newFileViewFormModel(config, 'Protokolle', 'main_scs');

  it('accepts a complete view in every mode', () => {
    for (const mode of ['publish', 'edit', 'section'] as const) {
      expect(fileViewValidations(valid, mode).isValid()).toBe(true);
    }
  });

  it('needs a title to publish or edit, not in the section editor', () => {
    const noTitle = { ...valid, title: ' ' };
    expect(fileViewValidations(noTitle, 'publish').hasErrors('title')).toBe(true);
    expect(fileViewValidations(noTitle, 'edit').hasErrors('title')).toBe(true);
    expect(fileViewValidations(noTitle, 'section').isValid()).toBe(true);
  });

  it('needs a menu only to publish', () => {
    const noMenu = { ...valid, parentMenu: '' };
    expect(fileViewValidations(noMenu, 'publish').hasErrors('parentMenu')).toBe(true);
    expect(fileViewValidations(noMenu, 'edit').isValid()).toBe(true);
  });

  it('needs a start folder everywhere', () => {
    expect(fileViewValidations({ ...valid, folder: '' }, 'section').hasErrors('folder')).toBe(true);
  });

  it('caps the typed values, not the picked ones', () => {
    const long = 'x'.repeat(51);
    expect(fileViewValidations({ ...valid, title: long }, 'edit').hasErrors('title')).toBe(true);
    expect(fileViewValidations({ ...valid, namePattern: long }, 'edit').hasErrors('namePattern')).toBe(true);
    expect(fileViewValidations({ ...valid, folder: long, parentMenu: long }, 'publish').isValid()).toBe(true);
  });
});
