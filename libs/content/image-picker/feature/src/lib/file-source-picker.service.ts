import { inject, Injectable, Provider } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { ActionSheetButton, ActionSheetController, ModalController, ToastController } from '@ionic/angular';

import { UploadService } from '@okr/avatar-data-access';
import { IMAGE_PICKER_I18N_KEYS } from '@okr/content-image-picker-util';
import { FILE_SOURCE_PICKER, FileSourcePicker, FileSourceResult } from '@okr/shared-config';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { DocumentModel, ImageConfig } from '@okr/shared-models';
import {
  acceptFor, availableSources, capFiles, fill, FileSource, FileSourceOptions, matchesAccept, PickerPlatform,
} from '@okr/shared-util-core';

import { takeCameraPhoto } from './camera.util';
import { canReadClipboardImages, ClipboardDeniedError, readClipboardImages } from './clipboard.util';
import { pickGalleryFiles } from './gallery.util';

const NONE: FileSourceResult = { kind: 'none' };

/**
 * Lets the user choose where a file comes from: the file dialog, the device gallery or camera (apps only),
 * the clipboard or the app's own storage. Which sources are offered is decided by `availableSources`.
 * Only this small service is eager; the album modal, the document browser and `@capacitor/camera` load on
 * demand (lazy-loading skill).
 */
@Injectable()
export class FileSourcePickerService implements FileSourcePicker {
  private readonly actionSheetController = inject(ActionSheetController);
  private readonly modalController = inject(ModalController);
  private readonly toastController = inject(ToastController);
  private readonly uploadService = inject(UploadService);
  private readonly appStore = inject(AppStore, { optional: true });
  private readonly i18n = inject(I18nService).translateAll({ ...IMAGE_PICKER_I18N_KEYS, cancel: '@cancel' });

  public pick(opts: FileSourceOptions): Promise<FileSourceResult> {
    return this.choose(opts, this.sourcesFor(opts, false));
  }

  public async pickFiles(opts: FileSourceOptions): Promise<File[]> {
    return this.filesOf(await this.choose(opts, this.sourcesFor(opts, true)));
  }

  // not async up to the single-source run: the file dialog must open within the tap's call stack
  private choose(opts: FileSourceOptions, sources: FileSource[]): Promise<FileSourceResult> {
    // no room left: open nothing (the native gallery would even read a limit of 0 as «no limit»)
    if (opts.max !== undefined && opts.max <= 0) return this.tellFull().then(() => NONE);
    if (sources.length === 0) return Promise.resolve(NONE);
    // a single source needs no menu: run it right inside the tap
    if (sources.length === 1) return this.run(sources[0], opts);
    return this.menu(opts, sources);
  }

  private async menu(opts: FileSourceOptions, sources: FileSource[]): Promise<FileSourceResult> {
    // The pick runs inside the button handler: Safari only opens a file dialog within the tap's call stack.
    let started: Promise<FileSourceResult> | undefined;
    const buttons: ActionSheetButton[] = [
      ...sources.map((source): ActionSheetButton => ({
        text: this.label(source, opts),
        handler: () => { started = this.run(source, opts); },
      })),
      { text: this.i18n.cancel(), role: 'cancel' },
    ];
    const sheet = await this.actionSheetController.create({ header: this.header(opts), buttons });
    await sheet.present();
    await sheet.onDidDismiss();
    return started ? started : NONE;
  }

  /** «Bild hinzufügen» for images only: a receipt, video or sound is not a picture */
  private header(opts: FileSourceOptions): string {
    switch (opts.preset) {
      case 'image': return this.i18n.source_header();
      case 'document': return this.i18n.source_header_document();
      default: return this.i18n.source_header_file();
    }
  }

  private filesOf(result: FileSourceResult): File[] {
    return result.kind === 'files' ? result.files : [];
  }

  private platform(): PickerPlatform {
    const platform = Capacitor.getPlatform();
    return platform === 'ios' || platform === 'android' ? platform : 'web';
  }

  private sourcesFor(opts: FileSourceOptions, files: boolean): FileSource[] {
    const anonymous = !this.appStore?.fbUser();
    return availableSources(opts, this.platform(), { anonymous, copyAvailable: false, files, clipboard: canReadClipboardImages(this.platform()) })
      // storage has a browser for images (the album) and documents (the document browser) only
      .filter((source) => source !== 'storage' || opts.preset === 'image' || opts.preset === 'document');
  }

  private label(source: FileSource, opts: FileSourceOptions): string {
    switch (source) {
      case 'upload': return this.i18n.source_upload();
      case 'gallery': return this.i18n.source_gallery();
      case 'camera': return this.i18n.source_camera();
      case 'clipboard': return this.i18n.source_clipboard();
      case 'storage': return opts.preset === 'document' ? this.i18n.source_documents() : this.i18n.source_album();
    }
  }

  private async run(source: FileSource, opts: FileSourceOptions): Promise<FileSourceResult> {
    switch (source) {
      case 'upload': return this.capped(await this.upload(opts), opts);
      case 'gallery': return this.capped(await this.accepted(await pickGalleryFiles(opts.multiple, opts.max, opts.preset === 'video' ? 'video' : 'photo'), opts), opts);
      case 'camera': return this.capped(await this.accepted(await takeCameraPhoto(), opts), opts);
      case 'clipboard': return this.capped(await this.clipboard(opts), opts);
      case 'storage': return this.capped(await this.storage(opts), opts);
    }
  }

  // not async: pickFile / pickMultipleFiles must open the dialog synchronously (see UploadService)
  private upload(opts: FileSourceOptions): Promise<FileSourceResult> {
    // the web dialog also takes bare extensions (a .md or .eml whose type the browser cannot name);
    // the apps' FilePicker takes mime types only
    const { accept, nativeTypes } = acceptFor(opts.preset, opts.mimeTypes);
    const types = this.platform() === 'web' ? accept.split(',').filter(Boolean) : nativeTypes;
    const picked = opts.multiple
      ? this.uploadService.pickMultipleFiles(types)
      : this.uploadService.pickFile(types).then((file) => (file ? [file] : []));
    return picked.then((files) => this.asFiles(files));
  }

  /**
   * Gallery and camera take no type filter of their own, so their files are checked against the
   * site's accept list here (a photo where only PDFs fit is dropped, with a toast). The upload
   * dialog is already filtered by the same list.
   */
  private async accepted(files: File[], opts: FileSourceOptions): Promise<FileSourceResult> {
    const { accept } = acceptFor(opts.preset, opts.mimeTypes);
    const kept = files.filter((file) => matchesAccept(file, accept));
    const dropped = files.length - kept.length;
    if (dropped > 0) {
      const toast = await this.toastController.create({ message: fill(this.i18n.type_toast(), { dropped }), duration: 4000 });
      await toast.present();
    }
    return this.asFiles(kept);
  }

  // the read starts before anything is awaited: Safari only allows it within the tap's call stack
  private async clipboard(opts: FileSourceOptions): Promise<FileSourceResult> {
    let files: File[];
    try {
      files = await readClipboardImages(this.platform());
    } catch (ex) {
      if (!(ex instanceof ClipboardDeniedError)) throw ex;
      await this.tell(this.i18n.clipboard_denied());
      return NONE;
    }
    if (files.length === 0) {
      await this.tell(this.i18n.clipboard_empty());
      return NONE;
    }
    return this.accepted(opts.multiple ? files : files.slice(0, 1), opts);
  }

  private async tell(message: string): Promise<void> {
    const toast = await this.toastController.create({ message, duration: 4000 });
    await toast.present();
  }

  private asFiles(files: File[]): FileSourceResult {
    return files.length ? { kind: 'files', files } : NONE;
  }

  private async storage(opts: FileSourceOptions): Promise<FileSourceResult> {
    if (opts.preset === 'document') return this.documents(opts);
    if (opts.preset !== 'image') {
      console.warn(`FileSourcePickerService: no storage source for preset '${opts.preset}' yet`);
      return NONE;
    }
    const { ImageAlbumModal } = await import('./image-album.modal');
    const modal = await this.modalController.create({
      component: ImageAlbumModal,
      componentProps: { multiple: opts.multiple, audience: opts.audience, max: opts.max },
      cssClass: 'modal-wide',
    });
    await modal.present();
    const { data, role } = await modal.onDidDismiss<ImageConfig[]>();
    return role === 'confirm' && data?.length ? { kind: 'images', images: data } : NONE;
  }

  private async documents(opts: FileSourceOptions): Promise<FileSourceResult> {
    const { DocumentBrowserModal } = await import('./document-browser.modal');
    const modal = await this.modalController.create({
      component: DocumentBrowserModal,
      componentProps: { multiple: opts.multiple, max: opts.max },
      cssClass: 'modal-wide',
    });
    await modal.present();
    const { data, role } = await modal.onDidDismiss<DocumentModel[]>();
    return role === 'confirm' && data?.length ? { kind: 'documents', documents: data } : NONE;
  }

  /** Keeps at most `max` of what was picked and tells the user when some were left out. */
  private async capped(result: FileSourceResult, opts: FileSourceOptions): Promise<FileSourceResult> {
    if (result.kind === 'files') {
      const { kept, dropped } = capFiles(result.files, opts.max);
      await this.tellDropped(dropped, opts.max);
      return kept.length ? { kind: 'files', files: kept } : NONE;
    }
    if (result.kind === 'images') {
      const { kept, dropped } = capFiles(result.images, opts.max);
      await this.tellDropped(dropped, opts.max);
      return kept.length ? { kind: 'images', images: kept } : NONE;
    }
    if (result.kind === 'documents') {
      const { kept, dropped } = capFiles(result.documents, opts.max);
      await this.tellDropped(dropped, opts.max);
      return kept.length ? { kind: 'documents', documents: kept } : NONE;
    }
    return result;
  }

  private async tellFull(): Promise<void> {
    const toast = await this.toastController.create({ message: this.i18n.full_toast(), duration: 4000 });
    await toast.present();
  }

  private async tellDropped(dropped: number, max: number | undefined): Promise<void> {
    if (dropped === 0 || max === undefined) return;
    const toast = await this.toastController.create({
      message: fill(this.i18n.limit_toast(), { max, dropped }),
      duration: 4000,
    });
    await toast.present();
  }
}

/** Provide in the app's root providers to offer the source menu to every file and image picker. */
export function provideFileSourcePicker(): Provider {
  return { provide: FILE_SOURCE_PICKER, useClass: FileSourcePickerService };
}
