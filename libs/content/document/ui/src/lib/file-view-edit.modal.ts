import { Component, computed, effect, inject, input, linkedSignal, signal } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';
import { firstValueFrom } from 'rxjs';

import { I18nService } from '@okr/shared-i18n';
import { CategoryListModel, UserModel } from '@okr/shared-models';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { getItemLabel } from '@okr/shared-util-core';
import { DOCUMENT_I18N_KEYS, DocumentI18n, FileViewFormModel, FileViewMode } from '@okr/content-document-util';

import { FileViewForm } from './file-view.form';

/**
 * Publishes a folder as a view, or edits a saved view (spec 1.189 §3.5). Dismisses with the edited
 * `FileViewFormModel` and role 'confirm'; the caller writes page, section and menu row.
 * A publish opens prefilled with a valid choice, so its bar shows from the start (building-forms:
 * «prefilled with a valid choice»); an edit shows it once something changed.
 */
@Component({
  selector: 'okr-file-view-edit-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, FileViewForm, IonContent],
  template: `
    <okr-header [i18n]="{ title: headerTitle() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" [showCancel]="formDirty()"
        (saveClicked)="save()" (cancelClicked)="cancel()" />
    }
    <ion-content class="ion-no-padding">
      @if (formData(); as formData) {
        <okr-file-view-form
          [formData]="formData" (formDataChange)="onFormDataChange($event)"
          [i18n]="i18n" [mode]="mode()" [currentUser]="currentUser()"
          [folderNames]="folderNames()" [folderLabels]="folderLabels()"
          [typeNames]="typeNames()" [typeLabels]="typeLabels()"
          [menuNames]="menuNames()" [menuLabels]="menuLabels()" [allTags]="allTags()"
          [showForm]="showForm()" (dirty)="formDirty.set($event)" (valid)="formValid.set($event)" />
      }
    </ion-content>
  `,
})
export class FileViewEditModal {
  private readonly modalController = inject(ModalController);
  private readonly i18nService = inject(I18nService);
  // direct inject, no store: the stores that open this modal would otherwise be imported back
  protected readonly i18n = this.i18nService.translateAll(DOCUMENT_I18N_KEYS) as DocumentI18n;

  public readonly mode = input<FileViewMode>('edit');
  public readonly view = input.required<FileViewFormModel>();
  public readonly currentUser = input<UserModel | undefined>();
  public readonly folderNames = input<string[]>([]);
  public readonly folderLabels = input<string[]>([]);
  /** the `document_type` category; its item labels are translated here */
  public readonly typeCategory = input<CategoryListModel | undefined>();
  public readonly menuNames = input<string[]>([]);
  public readonly menuLabels = input<string[]>([]);
  public readonly allTags = input('');

  /** the edited copy; the input itself is never written */
  protected readonly formData = linkedSignal<FileViewFormModel>(() => structuredClone(this.view()));
  protected readonly formDirty = signal(false);
  protected readonly formValid = signal(false);
  protected readonly showForm = signal(true);
  protected readonly showConfirmation = computed(() => this.formValid() && (this.formDirty() || this.mode() === 'publish'));

  protected readonly typeNames = computed(() => (this.typeCategory()?.items ?? []).map(item => item.name));
  protected readonly typeLabels = signal<string[]>([]);

  protected readonly headerTitle = computed(() => this.mode() === 'publish' ? this.i18n.view_publish_title() : this.i18n.view_edit_title());
  protected readonly changeConfirmationI18n = computed(() => ({
    cancel: this.i18n.cancel(),
    save: this.mode() === 'publish' ? this.i18n.view_publish_save() : this.i18n.view_save(),
  } as ChangeConfirmationI18n));

  constructor() {
    // data-driven keys (one per category item): translated once per category, not per render
    effect(() => {
      const category = this.typeCategory();
      const names = this.typeNames();
      void Promise.all(names.map(name => {
        const key = getItemLabel(category, name);
        return key.startsWith('@') ? firstValueFrom(this.i18nService.translate(key)) : Promise.resolve(key);
      })).then(labels => this.typeLabels.set(labels));
    });
  }

  protected onFormDataChange(formData: FileViewFormModel): void {
    this.formData.set(formData);
  }

  public async save(): Promise<void> {
    await dismissOverlay(this.modalController, this.formData(), 'confirm');
  }

  /** revert + a fresh form, which clears stale Vest state */
  public cancel(): void {
    this.formDirty.set(false);
    this.formData.set(structuredClone(this.view()));
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);
  }
}
