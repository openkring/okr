import { InjectionToken } from '@angular/core';
import type { DocumentModel, ImageConfig } from '@okr/shared-models';
import type { FileSourceOptions } from '@okr/shared-util-core';

export type { FilePreset, FileSource, FileSourceOptions, PickerPlatform } from '@okr/shared-util-core';

export type FileSourceResult =
  | { kind: 'none' }
  | { kind: 'files'; files: File[] }
  | { kind: 'images'; images: ImageConfig[] }
  | { kind: 'documents'; documents: DocumentModel[] };

export interface FileSourcePicker {
  /** Pick and (where the caller has no own upload) store; resolves to what was chosen. */
  pick(opts: FileSourceOptions): Promise<FileSourceResult>;
  /** Pick files only, without storing anything. */
  pickFiles(opts: FileSourceOptions): Promise<File[]>;
}

export const FILE_SOURCE_PICKER = new InjectionToken<FileSourcePicker>('FileSourcePicker');
