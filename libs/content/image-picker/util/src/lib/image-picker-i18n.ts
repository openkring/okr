import { Signal } from '@angular/core';

const PFX = '@content/image-picker/util.';

export const IMAGE_PICKER_I18N_KEYS = {
  source_upload: PFX + 'source_upload',
  source_gallery: PFX + 'source_gallery',
  source_album: PFX + 'source_album',
  source_camera: PFX + 'source_camera',
  source_clipboard: PFX + 'source_clipboard',
  source_documents: PFX + 'source_documents',
  source_header: PFX + 'source_header',
  source_header_document: PFX + 'source_header_document',
  source_header_file: PFX + 'source_header_file',
  limit_toast: PFX + 'limit_toast',
  type_toast: PFX + 'type_toast',
  full_toast: PFX + 'full_toast',
  clipboard_empty: PFX + 'clipboard_empty',
  clipboard_denied: PFX + 'clipboard_denied',
  album_title: PFX + 'album_title',
  tab_person: PFX + 'tab_person',
  tab_logo: PFX + 'tab_logo',
  tab_icon: PFX + 'tab_icon',
  tab_images: PFX + 'tab_images',
  album_search: PFX + 'album_search',
  album_empty: PFX + 'album_empty',
  album_add: PFX + 'album_add',
  browser_title: PFX + 'browser_title',
  browser_empty: PFX + 'browser_empty',
  browser_unfiled: PFX + 'browser_unfiled',
  browser_confirm: PFX + 'browser_confirm',
} satisfies Record<string, string>;

export type ImagePickerI18n = { [K in keyof typeof IMAGE_PICKER_I18N_KEYS]: Signal<string> };
