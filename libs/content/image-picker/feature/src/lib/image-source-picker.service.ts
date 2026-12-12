import { inject, Injectable, Provider } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { ActionSheetButton, ActionSheetController, ModalController } from '@ionic/angular';

import { UploadService } from '@okr/avatar-data-access';
import {
  IMAGE_PICKER_I18N_KEYS, IMAGE_SOURCE_PICKER, ImageSourceOptions, ImageSourcePicker, ImageSourceResult,
} from '@okr/content-image-picker-util';
import { IMAGE_MIMETYPES } from '@okr/shared-constants';
import { I18nService } from '@okr/shared-i18n';
import { ImageConfig } from '@okr/shared-models';

import { pickGalleryFiles } from './gallery.util';

type Source = 'upload' | 'gallery' | 'album';

const NONE: ImageSourceResult = { kind: 'none' };

/**
 * Lets the user choose where an image comes from: upload, the device gallery (apps only) or the album.
 * Only this small service is eager; the album modal is loaded on demand (lazy-loading skill).
 */
@Injectable()
export class ImageSourcePickerService implements ImageSourcePicker {
  private readonly actionSheetController = inject(ActionSheetController);
  private readonly modalController = inject(ModalController);
  private readonly uploadService = inject(UploadService);
  private readonly i18n = inject(I18nService).translateAll({ ...IMAGE_PICKER_I18N_KEYS, cancel: '@cancel' });

  public async pick(opts: ImageSourceOptions): Promise<ImageSourceResult> {
    // On mobile web the upload's own OS sheet already offers the photo library, so «Galerie» is for the apps.
    const sources: Source[] = Capacitor.isNativePlatform() ? ['upload', 'gallery', 'album'] : ['upload', 'album'];
    if (sources.length === 1) return this.run(sources[0], opts);

    // The pick runs inside the button handler: Safari only opens a file dialog within the tap's call stack.
    let started: Promise<ImageSourceResult> | undefined;
    const buttons: ActionSheetButton[] = [
      ...sources.map((source): ActionSheetButton => ({
        text: this.label(source),
        handler: () => { started = this.run(source, opts); },
      })),
      { text: this.i18n.cancel(), role: 'cancel' },
    ];
    const sheet = await this.actionSheetController.create({ header: this.i18n.source_header(), buttons });
    await sheet.present();
    await sheet.onDidDismiss();
    return started ? started : NONE;
  }

  private label(source: Source): string {
    switch (source) {
      case 'upload': return this.i18n.source_upload();
      case 'gallery': return this.i18n.source_gallery();
      case 'album': return this.i18n.source_album();
    }
  }

  private run(source: Source, opts: ImageSourceOptions): Promise<ImageSourceResult> {
    switch (source) {
      case 'upload': return this.upload(opts.multiple, opts.mimeTypes);
      case 'gallery': return pickGalleryFiles(opts.multiple).then((files) => this.asFiles(files));
      case 'album': return this.album(opts);
    }
  }

  // not async: pickFile / pickMultipleFiles must open the dialog synchronously (see UploadService)
  private upload(multiple: boolean, mimeTypes: readonly string[] = IMAGE_MIMETYPES): Promise<ImageSourceResult> {
    const accept = [...mimeTypes];
    const picked = multiple
      ? this.uploadService.pickMultipleFiles(accept)
      : this.uploadService.pickFile(accept).then((file) => (file ? [file] : []));
    return picked.then((files) => this.asFiles(files));
  }

  private asFiles(files: File[]): ImageSourceResult {
    return files.length ? { kind: 'files', files } : NONE;
  }

  private async album(opts: ImageSourceOptions): Promise<ImageSourceResult> {
    const { ImageAlbumModal } = await import('./image-album.modal');
    const modal = await this.modalController.create({
      component: ImageAlbumModal,
      componentProps: { multiple: opts.multiple, audience: opts.audience },
      cssClass: 'modal-wide',
    });
    await modal.present();
    const { data, role } = await modal.onDidDismiss<ImageConfig[]>();
    return role === 'confirm' && data?.length ? { kind: 'images', images: data } : NONE;
  }
}

/** Provide in the app's root providers to offer the source menu to image editors. */
export function provideImageSourcePicker(): Provider {
  return { provide: IMAGE_SOURCE_PICKER, useClass: ImageSourcePickerService };
}
