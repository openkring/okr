import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { ActionSheetController, AlertController, IonAccordion, IonButton, IonIcon, IonItem, IonLabel, IonList, IonNote, IonProgressBar, ToastController } from '@ionic/angular';

import { ENV, FILE_SOURCE_PICKER } from '@okr/shared-config';
import { I18nService } from '@okr/shared-i18n';
import { FileLogoPipe, FileSizePipe, PrettyDateTimePipe, SvgIconPipe } from '@okr/shared-pipes';
import { CountPill, EmptyList } from '@okr/shared-ui';
import { confirm, createActionSheetButton, createActionSheetOptions, showToast } from '@okr/shared-util-angular';
import { coerceBoolean, fill } from '@okr/shared-util-core';

import { PersonDocumentService } from '@okr/content-document-data-access';
import { PERSON_DOCUMENTS_I18N_KEYS, PersonDocument, PersonDocumentsI18n, splitBySize } from '@okr/content-document-util';

/**
 * The personal documents of one person, e.g. a training certificate: in the profile for the person itself, on the
 * person page for those in charge of members. Unlike okr-documents-accordion the files are private: they have
 * no entry in the tenant-readable `docs` collection.
 */
@Component({
  selector: 'okr-person-documents-accordion',
  standalone: true,
  imports: [
    FileLogoPipe, FileSizePipe, PrettyDateTimePipe, SvgIconPipe, CountPill, EmptyList,
    IonAccordion, IonButton, IonIcon, IonItem, IonLabel, IonList, IonNote, IonProgressBar
  ],
  styles: [`
    ion-item[slot="header"] ion-button { --color: currentColor; }
    .header-icon { font-size: 20px; color: inherit; margin-inline-end: 10px; }
    ion-accordion.accordion-expanded ion-label { font-weight: 600; }
    .info { font-size: 0.6rem; }
    .fileName { font-size: 0.9rem; }
  `],
  template: `
  <ion-accordion toggle-icon-slot="start" value="personDocuments">
    <ion-item slot="header" [color]="color()">
      <ion-icon class="header-icon" src="{{ 'document' | svgIcon }}" />
      <ion-label>{{ isOwner() ? i18n.title() : i18n.title_admin() }}</ion-label>
      @if(documents().length > 0) {
        <okr-count-pill slot="end" [count]="documents().length" />
      }
      @if(canAdd()) {
        <ion-button fill="clear" size="default" [disabled]="busy()" [attr.aria-label]="i18n.add()" (click)="add($event)">
          <ion-icon slot="icon-only" src="{{ 'add-circle' | svgIcon }}" />
        </ion-button>
      }
    </ion-item>
    <div slot="content">
      @if(busy()) {
        <ion-progress-bar type="indeterminate" />
      }
      <ion-item lines="none">
        <ion-note class="ion-text-wrap">{{ isOwner() ? i18n.intro() : i18n.intro_admin() }}</ion-note>
      </ion-item>
      @if(loadFailed()) {
        <okr-empty-list [message]="i18n.load_error()" />
      } @else if(documents().length > 0) {
        <ion-list lines="none">
          @for(document of documents(); track document.key) {
            <ion-item button [detail]="false" (click)="showActions(document)">
              <ion-icon src="{{ document.name | fileLogo }}" />&nbsp;
              <ion-label>
                <span class="info">{{ document.uploadedAt | prettyDateTime }} / {{ document.size | fileSize }}</span>
                <p class="fileName">{{ document.name }}</p>
              </ion-label>
            </ion-item>
          }
        </ion-list>
      } @else if(!busy()) {
        <okr-empty-list [message]="i18n.empty()" />
      }
    </div>
  </ion-accordion>
  `,
})
export class PersonDocumentsAccordion {
  private readonly service = inject(PersonDocumentService);
  private readonly filePicker = inject(FILE_SOURCE_PICKER, { optional: true });
  private readonly actionSheetController = inject(ActionSheetController);
  private readonly alertController = inject(AlertController);
  private readonly toastController = inject(ToastController);
  private readonly imgixBaseUrl = inject(ENV).services.imgixBaseUrl;
  protected readonly i18n = inject(I18nService).translateAll(PERSON_DOCUMENTS_I18N_KEYS) as PersonDocumentsI18n;

  /** the raw persons document id */
  public readonly personKey = input.required<string>();
  /** the profile page: the person looks at their own documents */
  public readonly isOwner = input(false);
  public readonly readOnly = input<boolean>(true);
  public readonly color = input('primary');

  protected readonly documents = signal<PersonDocument[]>([]);
  protected readonly busy = signal(false);
  protected readonly loadFailed = signal(false);
  private readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  protected readonly canAdd = computed(() => !this.isReadOnly() && !!this.filePicker && this.personKey() !== '');

  constructor() {
    effect(() => {
      const personKey = this.personKey();
      untracked(() => {
        this.documents.set([]);
        if (personKey) void this.load(personKey);
      });
    });
  }

  private async load(personKey: string): Promise<void> {
    this.busy.set(true);
    try {
      const documents = await this.service.list(personKey);
      if (personKey !== this.personKey()) return;   // another person was opened meanwhile
      this.documents.set(documents);
      this.loadFailed.set(false);
    } catch (error) {
      if (personKey !== this.personKey()) return;
      console.warn('PersonDocumentsAccordion.load', error);
      this.loadFailed.set(true);
    } finally {
      if (personKey === this.personKey()) this.busy.set(false);
    }
  }

  protected add(event: Event): void {
    event.stopPropagation();   // the button sits in the header, which toggles the accordion
    // nothing may be awaited before the picker: on Safari it has to stay inside the tap
    void this.filePicker?.pickFiles({ preset: 'document', multiple: true }).then((files) => this.upload(files));
  }

  private async upload(files: File[]): Promise<void> {
    if (files.length === 0) return;
    const personKey = this.personKey();
    const { accepted, tooLarge } = splitBySize(files);
    if (tooLarge.length > 0) {
      await showToast(this.toastController, fill(this.i18n.too_large(), { names: tooLarge.map((f) => f.name).join(', ') }));
    }
    if (accepted.length === 0) return;
    this.busy.set(true);
    try {
      for (const file of accepted) await this.service.upload(personKey, file);
      await showToast(this.toastController, this.i18n.uploaded());
    } catch (error) {
      console.error('PersonDocumentsAccordion.upload', error);
      await showToast(this.toastController, this.i18n.upload_error());
    }
    // also after a failure: the files before the failed one are stored
    await this.load(this.personKey());
  }

  protected async showActions(document: PersonDocument): Promise<void> {
    const options = createActionSheetOptions(this.i18n.as_title());
    options.buttons.push(createActionSheetButton('document.download', this.i18n.download(), this.imgixBaseUrl, 'download'));
    if (!this.isReadOnly()) {
      options.buttons.push(createActionSheetButton('document.delete', this.i18n.delete(), this.imgixBaseUrl, 'trash'));
    }
    options.buttons.push(createActionSheetButton('cancel', this.i18n.cancel(), this.imgixBaseUrl, 'cancel'));
    const sheet = await this.actionSheetController.create(options);
    await sheet.present();
    const { data } = await sheet.onDidDismiss();
    if (data?.action === 'document.download') await this.download(document);
    else if (data?.action === 'document.delete') await this.delete(document);
  }

  private async download(document: PersonDocument): Promise<void> {
    this.busy.set(true);
    try {
      await this.service.download(this.personKey(), document);
    } catch (error) {
      console.error('PersonDocumentsAccordion.download', error);
      await showToast(this.toastController, this.i18n.download_error());
    } finally {
      this.busy.set(false);
    }
  }

  private async delete(document: PersonDocument): Promise<void> {
    if (!await confirm(this.alertController, this.i18n.delete_confirm(), this.i18n.ok(), this.i18n.cancel(), true)) return;
    try {
      await this.service.delete(this.personKey(), document);
      await showToast(this.toastController, this.i18n.delete_conf());
    } catch (error) {
      console.error('PersonDocumentsAccordion.delete', error);
      await showToast(this.toastController, this.i18n.delete_error());
    }
    await this.load(this.personKey());
  }
}
