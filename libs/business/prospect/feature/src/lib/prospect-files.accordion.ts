import { Component, computed, inject, input, resource, signal } from '@angular/core';
import { IonAccordion, IonButton, IonIcon, IonItem, IonLabel, IonList } from '@ionic/angular';

import { FILE_SOURCE_PICKER } from '@okr/shared-config';
import { I18nService } from '@okr/shared-i18n';
import { ProspectFileModel, ProspectModel } from '@okr/shared-models';
import { FileLogoPipe, FileSizePipe, PrettyDatePipe, SvgIconPipe } from '@okr/shared-pipes';
import { CountPill, EmptyList, Spinner } from '@okr/shared-ui';
import { AlertService } from '@okr/shared-util-angular';
import { coerceBoolean, fill } from '@okr/shared-util-core';

import { ProspectFileService } from '@okr/business-prospect-data-access';
import { PROSPECT_I18N_KEYS, ProspectI18n } from '@okr/business-prospect-util';

/**
 * The private files of one prospect (spec 1.209 §4.6): upload, download, delete. Only the admins of the
 * prospect's tenants can read or write them (firestore.rules, storage-private.rules), so this replaces the
 * shared documents accordion, whose `docs` are readable by every tenant member.
 *
 * `tag` picks which files the accordion shows and stamps new uploads: '' (default) = the general files,
 * `milestone:<kind>` = the files of one milestone (spec §4.7). Place it inside an `ion-accordion-group`.
 */
@Component({
  selector: 'okr-prospect-files-accordion',
  standalone: true,
  imports: [
    FileLogoPipe, FileSizePipe, PrettyDatePipe, SvgIconPipe, Spinner, EmptyList, CountPill,
    IonAccordion, IonItem, IonLabel, IonButton, IonIcon, IonList,
  ],
  styles: [`
    ion-item[slot="header"] ion-button { --color: currentColor; }
    .header-icon { font-size: 20px; color: inherit; margin-inline-end: 10px; }
    .info { font-size: 0.7rem; }
    .fileName { font-size: 0.9rem; }
    input[type="file"] { display: none; }
  `],
  template: `
    <ion-accordion toggle-icon-slot="start" [value]="'files-' + tag()">
      <ion-item slot="header" [color]="color()">
        <ion-icon class="header-icon" src="{{ 'document' | svgIcon }}" />
        <ion-label>{{ title() ?? i18n.form_attachments() }}</ion-label>
        <!-- an empty slotted pill still takes the end-slot margin and pushes the (+) inwards -->
        @if (files().length > 0) {
          <okr-count-pill slot="end" [count]="files().length" />
        }
        @if (!isReadOnly()) {
          <ion-button fill="clear" size="default" [disabled]="busy()" (click)="choose(picker); $event.stopPropagation()">
            <ion-icon slot="icon-only" src="{{ 'add-circle' | svgIcon }}" />
          </ion-button>
        }
      </ion-item>
      <div slot="content">
        <input #picker type="file" (change)="onPicked($event)" />
        @if (filesResource.isLoading() && !filesResource.hasValue()) {
          <okr-spinner />
        } @else if (files().length === 0) {
          <okr-empty-list [message]="i18n.files_empty()" />
        } @else {
          <ion-list lines="none">
            @for (file of files(); track file.okey) {
              <ion-item>
                <ion-icon slot="start" src="{{ file.name | fileLogo }}" />
                <ion-label>
                  <span class="info">{{ file.uploadedAt | prettyDate }} / {{ file.size | fileSize }}</span>
                  <p class="fileName">{{ file.name }}</p>
                </ion-label>
                <ion-button slot="end" fill="clear" [attr.aria-label]="i18n.files_download()" (click)="download(file)">
                  <ion-icon slot="icon-only" src="{{ 'download' | svgIcon }}" />
                </ion-button>
                @if (!isReadOnly()) {
                  <ion-button slot="end" fill="clear" color="danger" [attr.aria-label]="i18n.files_delete()" (click)="remove(file)">
                    <ion-icon slot="icon-only" src="{{ 'trash' | svgIcon }}" />
                  </ion-button>
                }
              </ion-item>
            }
          </ion-list>
        }
      </div>
    </ion-accordion>
  `,
})
export class ProspectFilesAccordion {
  private readonly fileService = inject(ProspectFileService);
  private readonly alertService = inject(AlertService);
  private readonly filePicker = inject(FILE_SOURCE_PICKER, { optional: true });
  protected readonly i18n = inject(I18nService).translateAll(PROSPECT_I18N_KEYS) as ProspectI18n;

  /** a saved prospect (with its okey) */
  public readonly prospect = input.required<ProspectModel>();
  /** '' = general files, `milestone:<kind>` = one milestone's files */
  public readonly tag = input('');
  public readonly color = input('primary');
  public readonly title = input<string | undefined>();
  public readonly readOnly = input(true);
  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));

  protected readonly busy = signal(false);

  protected readonly filesResource = resource({
    params: () => this.prospect().okey,
    loader: ({ params }) => (params ? this.fileService.list(params) : Promise.resolve([] as ProspectFileModel[])),
  });
  protected readonly files = computed(() => (this.filesResource.value() ?? []).filter((f) => f.tag === this.tag()));

  /**
   * The app's file-source picker, files only: the prospect's files live in their own collection and
   * the private bucket, so no stored document can be linked. Any file type, as the plain input.
   * Without the picker the plain input opens. No `await` before either: Safari.
   */
  protected choose(input: HTMLInputElement): void {
    if (!this.filePicker) {
      input.click();
      return;
    }
    void this.filePicker.pickFiles({ preset: 'document', multiple: false, mimeTypes: ['*/*'] })
      .then((files) => this.upload(files[0]))
      .catch((err) => {
        console.error('ProspectFilesAccordion.choose: picking a file failed', err);
        this.alertService.error(this.i18n.file_upload_error());
      });
  }

  protected async onPicked(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const picked = input.files?.[0];
    input.value = '';   // the same file may be picked again
    await this.upload(picked);
  }

  private async upload(picked: File | undefined): Promise<void> {
    if (!picked) return;
    this.busy.set(true);
    try {
      await this.fileService.upload(this.prospect(), picked, this.tag());
      this.filesResource.reload();
    } catch (e) {
      console.error('ProspectFilesAccordion.upload', e);
      this.alertService.error(this.i18n.file_upload_error());
    } finally {
      this.busy.set(false);
    }
  }

  protected async download(file: ProspectFileModel): Promise<void> {
    try {
      await this.fileService.download(this.prospect(), file);
    } catch (e) {
      console.error('ProspectFilesAccordion.download', e);
      this.alertService.error(this.i18n.file_download_error());
    }
  }

  protected async remove(file: ProspectFileModel): Promise<void> {
    if (this.isReadOnly()) return;
    if (!(await this.alertService.confirm(fill(this.i18n.files_delete_confirm(), { name: file.name }), true))) return;
    try {
      await this.fileService.delete(this.prospect(), file);
      this.filesResource.reload();
    } catch (e) {
      console.error('ProspectFilesAccordion.delete', e);
      this.alertService.error(this.i18n.file_delete_error());
    }
  }
}
