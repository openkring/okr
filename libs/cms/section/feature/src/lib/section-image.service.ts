import { inject, Injectable } from '@angular/core';
import { ActionSheetController, AlertController } from '@ionic/angular';

import { ImageConfig, ImageType, SectionModel, UserModel } from '@okr/shared-models';
import { IMAGE_MIMETYPES } from '@okr/shared-constants';
import { FILE_SOURCE_PICKER } from '@okr/shared-config';
import { sanitizeFileName } from '@okr/shared-util-core';
import { confirm, createActionSheetButton, createActionSheetOptions } from '@okr/shared-util-angular';
import { UploadService } from '@okr/avatar-data-access';
import { applyImagesToSlot, getSectionImageSlots, ImageSlot, isSlotOccupied } from '@okr/cms-section-util';

export interface SectionImageUploadLabels {
  slotLogo: string;
  slotHero: string;
  overwriteTitle: string;
  overwriteMessage: string;
  ok: string;
  cancel: string;
  uploadTitle: string;
  actionSheetTitle: string;
}

/**
 * Orchestrates image uploads for the section-list quick action:
 * pick a slot (for multi-slot sections there is exactly one), confirm overwrite for an occupied
 * single slot, upload the file(s), create the backing document(s), and return the updated section.
 * Returns undefined when the user cancels at any step (caller then persists nothing).
 */
@Injectable({ providedIn: 'root' })
export class SectionImageService {
  private readonly uploadService = inject(UploadService);
  /** Hochladen · Galerie · Kamera (spec 1.238); absent without a provider: the plain file dialog */
  private readonly filePicker = inject(FILE_SOURCE_PICKER, { optional: true });
  private readonly alertController = inject(AlertController);
  private readonly actionSheetController = inject(ActionSheetController);

  public async uploadToSection(
    section: SectionModel,
    tenantId: string,
    labels: SectionImageUploadLabels,
    currentUser?: UserModel,
  ): Promise<SectionModel | undefined> {
    const slots = getSectionImageSlots(section);
    if (slots.length === 0) return undefined;

    const slot = slots.length === 1 ? slots[0] : await this.chooseSlot(slots, labels);
    if (!slot) return undefined;

    if (!slot.multi && isSlotOccupied(section, slot)) {
      const ok = await confirm(this.alertController, labels.overwriteMessage, labels.ok, labels.cancel, true);
      if (ok !== true) return undefined;
    }

    const basePath = `tenant/${tenantId}/section/${section.okey}`;
    const files = this.filePicker
      ? await this.filePicker.pickFiles({ preset: 'image', multiple: slot.multi, sources: ['upload', 'gallery', 'camera', 'clipboard'] })
      : slot.multi
        ? await this.uploadService.pickMultipleFiles(IMAGE_MIMETYPES)
        : [await this.uploadService.pickFile(IMAGE_MIMETYPES)].filter((f): f is File => !!f);
    if (!files.length) return undefined;

    // the storage path must be sanitized (spaces/umlauts break the image url); labels keep the raw name
    const pathOf = (f: File) => `${basePath}/${sanitizeFileName(f.name)}`;
    const uploads = files.map(f => ({ file: f, fullPath: pathOf(f) }));
    const urls = await this.uploadService.uploadFiles(uploads, labels.uploadTitle);
    if (!urls) return undefined;

    const documentKeys = await Promise.all(files.map((f, idx) => {
      const downloadUrl = urls[idx];
      if (!downloadUrl) return Promise.resolve(undefined);
      return this.uploadService.createAndSaveDocument(f, tenantId, pathOf(f), downloadUrl, currentUser);
    }));

    // seed the attribution from the file's own IPTC/EXIF metadata; '' for the many files that carry none
    const credits = await Promise.all(files.map((f, idx) =>
      urls[idx] ? this.uploadService.readImageCredit(pathOf(f)) : Promise.resolve('')));

    const newImages: ImageConfig[] = files.map((f, idx) => ({
      label: f.name.replace(/\.[^.]+$/, ''),
      type: ImageType.Image,
      url: pathOf(f),
      actionUrl: '',
      altText: f.name.replace(/\.[^.]+$/, ''),
      overlay: '',
      documentKey: documentKeys[idx] ?? '',
      credit: credits[idx] ?? '',
    }));

    return applyImagesToSlot(section, slot, newImages);
  }

  private async chooseSlot(slots: ImageSlot[], labels: SectionImageUploadLabels): Promise<ImageSlot | undefined> {
    const options = createActionSheetOptions(labels.actionSheetTitle);
    for (const slot of slots) {
      const label = slot.field === 'logo' ? labels.slotLogo : labels.slotHero;
      options.buttons.push(createActionSheetButton(`slot.${slot.field}`, label, ''));
    }
    options.buttons.push(createActionSheetButton('cancel', labels.cancel, ''));
    const sheet = await this.actionSheetController.create(options);
    await sheet.present();
    const { data } = await sheet.onDidDismiss();
    if (!data?.action?.startsWith('slot.')) return undefined;
    const field = data.action.slice('slot.'.length);
    return slots.find(s => s.field === field);
  }
}
