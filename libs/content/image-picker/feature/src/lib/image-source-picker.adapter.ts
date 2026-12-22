import { inject, Injectable, Provider } from '@angular/core';

import {
  IMAGE_SOURCE_PICKER, ImageSourceOptions, ImageSourcePicker, ImageSourceResult,
} from '@okr/content-image-picker-util';
import { FILE_SOURCE_PICKER } from '@okr/shared-config';

import { FileSourcePickerService } from './file-source-picker.service';

/**
 * The old image-only picker contract on top of the file-source picker, until its consumers
 * inject `FILE_SOURCE_PICKER` themselves (spec 1.238).
 */
@Injectable()
export class ImageSourcePickerService implements ImageSourcePicker {
  private readonly picker = inject(FILE_SOURCE_PICKER);

  public async pick(opts: ImageSourceOptions): Promise<ImageSourceResult> {
    const result = await this.picker.pick({ preset: 'image', multiple: opts.multiple, audience: opts.audience, mimeTypes: opts.mimeTypes });
    // 'documents' cannot come out of the image preset
    return result.kind === 'documents' ? { kind: 'none' } : result;
  }
}

/** Provide in the app's root providers to offer the source menu to image editors (also provides the file-source picker). */
export function provideImageSourcePicker(): Provider[] {
  return [
    { provide: FILE_SOURCE_PICKER, useClass: FileSourcePickerService },
    { provide: IMAGE_SOURCE_PICKER, useClass: ImageSourcePickerService },
  ];
}
