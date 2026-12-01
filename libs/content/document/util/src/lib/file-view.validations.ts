import { enforce, omitWhen, staticSuite, test } from 'vest';

import { NAME_LENGTH } from '@okr/shared-constants';
import { FilesConfig } from '@okr/shared-models';
import { stringValidations } from '@okr/shared-util-core';

// Vest messages are i18n keys: okr-error-note resolves any message starting with '@'.

/**
 * Where the file-view form is used (spec 1.189 §3.5):
 * - `publish`: «Als Ansicht veröffentlichen» on a folder — creates page + section + menu row
 * - `edit`:    «Ansicht bearbeiten» on a saved view — changes the section and the page name
 * - `section`: the config of a `files` section in the section editor — no title, no menu
 */
export type FileViewMode = 'publish' | 'edit' | 'section';

/** The form model behind the file-view form: the view's settings plus what only publishing needs. */
export interface FileViewFormModel {
  title: string;         // page name and menu label (publish, edit)
  folder: string;        // start folder okey, or 'root'
  types: string[];       // document_type items
  tags: string;          // comma-separated; ANY matches
  namePattern: string;   // glob on file name or title
  grid: boolean;         // view 'grid' instead of 'list'
  lockToFolder: boolean;
  recursive: boolean;
  showFilterBar: boolean;
  adminOnly: boolean;    // publish: the menu row needs contentAdmin instead of registered (owner decision Q1)
  parentMenu: string;    // publish: name of the menu the row is appended to
}

/** The form model for a view: the config's settings, plus the title and the parent menu. */
export function newFileViewFormModel(config: FilesConfig, title = '', parentMenu = ''): FileViewFormModel {
  return {
    title,
    folder: config.folder,
    types: [...config.types],
    tags: config.tags,
    namePattern: config.namePattern,
    grid: config.view === 'grid',
    lockToFolder: config.lockToFolder,
    recursive: config.recursive,
    showFilterBar: config.showFilterBar,
    adminOnly: false,
    parentMenu,
  };
}

/**
 * The view the form describes. What the form does not show (`mime`, `sort`, `sortAsc`) is kept from
 * `base`, so editing a view never resets a value set by a link or an earlier save.
 */
export function filesConfigOf(model: FileViewFormModel, base: FilesConfig): FilesConfig {
  return {
    ...base,
    folder: model.folder.trim(),
    types: [...model.types],
    tags: model.tags.split(',').map(t => t.trim()).filter(t => t.length > 0).join(','),
    namePattern: model.namePattern.trim(),
    view: model.grid ? 'grid' : 'list',
    lockToFolder: model.lockToFolder,
    recursive: model.recursive,
    showFilterBar: model.showFilterBar,
  };
}

/** The menu row's role of a published view (owner decision Q1: members, unless restricted). */
export function fileViewRoleNeeded(model: Pick<FileViewFormModel, 'adminOnly'>): 'registered' | 'contentAdmin' {
  return model.adminOnly ? 'contentAdmin' : 'registered';
}

/**
 * The file-view form. Bridge it with a closure that passes the mode (validateVestTree passes the model only).
 * No cap on `folder` and `parentMenu`: both are picked, not typed (building-forms, length rule 1).
 */
export const fileViewValidations = staticSuite((model: FileViewFormModel, mode: FileViewMode = 'section') => {
  omitWhen(mode === 'section', () => {
    stringValidations('title', model.title, NAME_LENGTH);
    test('title', '@content/document/feature.view.validation.titleRequired', () => {
      enforce(model.title.trim()).isNotBlank();
    });
  });
  test('folder', '@content/document/feature.view.validation.folderRequired', () => {
    enforce(model.folder.trim()).isNotBlank();
  });
  stringValidations('namePattern', model.namePattern, NAME_LENGTH);
  omitWhen(mode !== 'publish', () => {
    test('parentMenu', '@content/document/feature.view.validation.menuRequired', () => {
      enforce(model.parentMenu.trim()).isNotBlank();
    });
  });
});
