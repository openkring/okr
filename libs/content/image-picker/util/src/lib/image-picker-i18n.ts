import { Signal } from '@angular/core';

const PFX = '@content/image-picker/util.';

export const IMAGE_PICKER_I18N_KEYS = {
  source_upload: PFX + 'source_upload',
  source_gallery: PFX + 'source_gallery',
  source_album: PFX + 'source_album',
  source_header: PFX + 'source_header',
  album_title: PFX + 'album_title',
  tab_person: PFX + 'tab_person',
  tab_logo: PFX + 'tab_logo',
  tab_icon: PFX + 'tab_icon',
  tab_images: PFX + 'tab_images',
  album_search: PFX + 'album_search',
  album_empty: PFX + 'album_empty',
  album_add: PFX + 'album_add',
} satisfies Record<string, string>;

export type ImagePickerI18n = { [K in keyof typeof IMAGE_PICKER_I18N_KEYS]: Signal<string> };
