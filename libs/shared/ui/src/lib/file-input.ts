import { Component, computed, inject, input, model } from '@angular/core';
import { IonButton, IonItem, IonLabel, IonNote } from '@ionic/angular';

import { FILE_SOURCE_PICKER } from '@okr/shared-config';
import { acceptFor, coerceBoolean, type FilePreset, type FileSource } from '@okr/shared-util-core';
import { HelperVisibility } from '@okr/shared-util-angular';

export interface FileInputI18n {
  name: string;
  label: string;
  helper?: string;
}

/**
 * Picks one or more local files. It only SELECTS — uploading is the caller's job, because
 * where a file goes (storage path, encryption, album) differs per feature (see the `images` skill).
 * The value is the list of picked files; with `multiple` false it holds at most one.
 *
 * Usage example:
 *  <okr-file-input [i18n]="fileI18n()" accept="application/pdf,image/*" [multiple]="false"
 *    [files]="files()" (filesChange)="onFiles($event)" [readOnly]="false" />
 */
@Component({
  selector: 'okr-file-input',
  standalone: true,
  imports: [IonButton, IonItem, IonLabel, IonNote],
  styles: [`
    input[type=file] { padding: 8px 0; width: 100%; }
    ion-item.helper { --min-height: 0; }
    .file-name { font-size: 14px; color: var(--ion-color-medium); }
  `],
  template: `
    <ion-item lines="none">
      <ion-label position="stacked">{{ i18n().label }}</ion-label>
      @if (usesPicker()) {
        <ion-button fill="outline" [disabled]="isReadOnly()" (click)="onPickClick()">{{ i18n().label }}</ion-button>
        @if (pickedName()) {
          <ion-note class="file-name">{{ pickedName() }}</ion-note>
        }
      } @else {
        <input type="file" [name]="i18n().name" [attr.accept]="acceptAttribute()" [multiple]="isMultiple()"
          [disabled]="isReadOnly()" (change)="onChange($event)" />
      }
    </ion-item>
    @if (isMultiple() && files().length > 1) {
      @for (file of files(); track $index) {
        <ion-item lines="none" class="helper">
          <ion-note class="file-name">{{ file.name }}</ion-note>
        </ion-item>
      }
    }
    @if(shouldShowHelper() && i18n().helper) {
      <ion-item lines="none" class="helper">
        <ion-note>{{ i18n().helper }}</ion-note>
      </ion-item>
    }
  `,
})
export class FileInput {
  private readonly helperVisibility = inject(HelperVisibility);
  /** false hides the helper text; the user's «Hilfetexte anzeigen» setting hides it as well */
  public readonly showHelper = input(true);
  protected readonly shouldShowHelper = computed(() => this.helperVisibility.showHelpers() && coerceBoolean(this.showHelper()));

  // inputs
  public readonly i18n = input.required<FileInputI18n>();
  public files = model<File[]>([]); // the picked files, two-way bound
  /** the accept attribute of the file dialog, e.g. 'image/*' or DEFAULT_ACCEPT_ATTRIBUTE */
  public readonly accept = input<string | undefined>(undefined);
  /** with a preset (and the app's file-source picker) the control is a button opening the source sheet */
  public readonly preset = input<FilePreset | undefined>(undefined);
  /** narrows the sources the preset offers; public forms pass upload, gallery, camera (no storage) */
  public readonly sources = input<readonly FileSource[] | undefined>(undefined);
  /** the accepted types of this site; replaces the preset's list (see FileSourceOptions.mimeTypes) */
  public readonly mimeTypes = input<readonly string[] | undefined>(undefined);
  /** the most files one pick may return */
  public readonly max = input<number | undefined>(undefined);
  public readonly multiple = input(false);
  public readonly readOnly = input.required<boolean>();

  // coerced boolean inputs
  protected readonly isMultiple = computed(() => coerceBoolean(this.multiple()));
  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));

  private readonly picker = inject(FILE_SOURCE_PICKER, { optional: true });
  protected readonly usesPicker = computed(() => !!this.preset() && !!this.picker);
  /** the name next to the picker button: a single picked file, also in multiple mode (several are listed below) */
  protected readonly pickedName = computed(() => (this.files().length === 1 ? this.files()[0].name : ''));
  protected readonly acceptAttribute = computed(() => {
    const preset = this.preset();
    return this.accept() ?? (preset ? acceptFor(preset, this.mimeTypes()).accept : '*/*');
  });

  protected async onPickClick(): Promise<void> {
    const preset = this.preset();
    if (!preset || !this.picker) return;
    const picked = await this.picker.pickFiles({
      preset, multiple: this.isMultiple(), max: this.max(), sources: this.sources(), mimeTypes: this.mimeTypes(),
    });
    if (picked.length > 0) this.files.set(this.isMultiple() ? picked : picked.slice(0, 1));
  }

  protected onChange(event: Event): void {
    const picked = Array.from((event.target as HTMLInputElement).files ?? []);
    this.files.set(this.isMultiple() ? picked : picked.slice(0, 1));
  }
}
