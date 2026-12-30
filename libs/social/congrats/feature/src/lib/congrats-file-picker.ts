import { Component, ElementRef, inject, output, viewChild } from '@angular/core';

import { FILE_SOURCE_PICKER } from '@okr/shared-config';
import { I18nService } from '@okr/shared-i18n';
import { AlertService } from '@okr/shared-util-angular';

import { CONGRATS_I18N_KEYS, CONGRATS_MIME_TYPES, congratsFileType } from '@okr/social-congrats-util';

/** Picks the picture or animation of a card; refuses what the server would refuse. */
@Component({
  selector: 'okr-congrats-file-picker',
  standalone: true,
  styles: [`input { display: none; }`],
  template: `<input #picker type="file" [accept]="accept" (change)="onPicked()" />`,
})
export class CongratsFilePicker {
  private readonly alertService = inject(AlertService);
  private readonly filePicker = inject(FILE_SOURCE_PICKER, { optional: true });
  private readonly i18n = inject(I18nService).translateAll(CONGRATS_I18N_KEYS);
  private readonly picker = viewChild.required<ElementRef<HTMLInputElement>>('picker');

  public readonly picked = output<File>();

  protected readonly accept = [...CONGRATS_MIME_TYPES, '.html'].join(',');

  /** No `await` before the picker or the input opens: Safari. */
  public open(): void {
    if (!this.filePicker) {
      this.picker().nativeElement.click();
      return;
    }
    void this.filePicker.pickFiles({ preset: 'document', multiple: false, mimeTypes: CONGRATS_MIME_TYPES })
      .then(files => { if (files[0]) this.accepted(files[0]); })
      .catch((e: unknown) => {
        console.error('CongratsFilePicker.open: picking a file failed', e);
        void this.alertService.showToast(this.i18n.file_invalid());
      });
  }

  protected onPicked(): void {
    const picker = this.picker().nativeElement;
    const file = picker.files?.[0];
    picker.value = ''; // the same file may be picked again
    if (file) this.accepted(file);
  }

  private accepted(file: File): void {
    if (congratsFileType(file)) this.picked.emit(file);
    else void this.alertService.showToast(this.i18n.file_invalid());
  }
}
