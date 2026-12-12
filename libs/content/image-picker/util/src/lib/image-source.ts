import { InjectionToken } from '@angular/core';

import { ImageConfig } from '@okr/shared-models';
import { ImageAudience } from '@okr/shared-util-core';

/** What the host asks the picker for. */
export interface ImageSourceOptions {
  multiple: boolean;
  audience: ImageAudience;
  /** what the upload dialog accepts; IMAGE_MIMETYPES when unset (the scene of a hero adds svg) */
  mimeTypes?: readonly string[];
}

/** What the user chose. */
export type ImageSourceResult =
  | { kind: 'none' }
  | { kind: 'files'; files: File[] } // Upload or Gallery: the host uploads them
  | { kind: 'images'; images: ImageConfig[] }; // Album: ready to add, no upload

/** Lets the user pick an image source (upload, gallery, album). Provided by the app; optional for hosts. */
export interface ImageSourcePicker {
  pick(opts: ImageSourceOptions): Promise<ImageSourceResult>;
}

export const IMAGE_SOURCE_PICKER = new InjectionToken<ImageSourcePicker>('ImageSourcePicker');
