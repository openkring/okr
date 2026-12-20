import { enforce, omitWhen, staticSuite, test } from 'vest';

import { DESCRIPTION_LENGTH, SHORT_NAME_LENGTH } from '@okr/shared-constants';
import { FolderModel } from '@okr/shared-models';
import { baseValidations, stringValidations } from '@okr/shared-util-core';

import { isValidAlbumFolderName } from './album-folder-name.util';

export const FOLDER_SORT_ORDER_MIN = -9999;
export const FOLDER_SORT_ORDER_MAX = 9999;

/** Error of a folder name inside a website album tree that is no valid page address (`safari_sambia`). */
export const FOLDER_ALBUM_NAME_ERROR = '@content/folder/ui.name.albumName';

/**
 * @param inAlbum the folder lies inside a website's album tree (isInAlbumTree): its name becomes a page address,
 * so only letters a–z, digits and `-` pass (isValidAlbumFolderName).
 */
export const folderValidations = staticSuite((model: FolderModel, tenants: string, tags: string, inAlbum = false) => {
  baseValidations(model, tenants, tags);
  stringValidations('name', model.name, SHORT_NAME_LENGTH);
  omitWhen(!inAlbum || typeof model.name !== 'string' || model.name.length === 0, () => {
    test('name', FOLDER_ALBUM_NAME_ERROR, () => {
      enforce(isValidAlbumFolderName(model.name)).isTruthy();
    });
  });
  stringValidations('description', model.description, DESCRIPTION_LENGTH);
  stringValidations('title', model.title, SHORT_NAME_LENGTH);
  // optional: legacy folders have no sortOrder; undefined = alphabetical
  omitWhen(model.sortOrder === undefined || model.sortOrder === null, () => {
    test('sortOrder', 'notInteger', () => {
      enforce(Number.isInteger(model.sortOrder)).isTruthy();
    });
    test('sortOrder', 'tooSmall', () => {
      enforce(model.sortOrder).greaterThanOrEquals(FOLDER_SORT_ORDER_MIN);
    });
    test('sortOrder', 'tooLarge', () => {
      enforce(model.sortOrder).lessThanOrEquals(FOLDER_SORT_ORDER_MAX);
    });
  });
});
