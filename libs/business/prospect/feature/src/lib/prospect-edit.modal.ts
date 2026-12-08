import { Component, computed, inject, Injector, input, linkedSignal, resource, signal } from '@angular/core';
import { IonAccordionGroup, IonContent, ModalController } from '@ionic/angular';

import { DEFAULT_TAGS } from '@okr/shared-constants';
import { I18nService } from '@okr/shared-i18n';
import { AppConfigCollection, ProspectModel, UserModel } from '@okr/shared-models';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { coerceBoolean, safeStructuredClone } from '@okr/shared-util-core';

import { AppStore } from '@okr/shared-feature';
import { PROSPECT_I18N_KEYS, PROSPECT_SOURCE_CATEGORY, PROSPECT_STAGE_CATEGORY, ProspectI18n, sourceLabelsOf, sourceOptions, stageLabelsOf, stageOptions } from '@okr/business-prospect-util';
import { ProspectForm } from '@okr/business-prospect-ui';

import { createItemLabeler } from './prospect-item-labels';
import { ProspectFilesAccordion } from './prospect-files.accordion';

/**
 * Edit (or create) a prospect. Returns the edited model via `dismiss(model, 'confirm')`; the
 * opener persists it. A new prospect is told apart by an empty `okey`.
 */
@Component({
  selector: 'okr-prospect-edit-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, ProspectForm, ProspectFilesAccordion, IonAccordionGroup, IonContent],
  template: `
    <okr-header [i18n]="{ title: headerTitle() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
      @if (formData(); as formData) {
        <okr-prospect-form
          [formData]="formData"
          (formDataChange)="onFormDataChange($event)"
          [i18n]="i18n"
          [stageOptions]="stageList()"
          [sourceOptions]="sourceList()"
          [currentUser]="currentUser()"
          [tenantId]="tenantId()"
          [allTags]="allTags()"
          [showForm]="showForm()"
          [isPlatform]="isPlatform()"
          [tenantIds]="tenantIds()"
          [readOnly]="isReadOnly()"
          (dirty)="formDirty.set($event)"
          (valid)="formValid.set($event)"
        />
      }
      <!-- private files (admins only): only once the prospect exists, they hang off its okey -->
      @if (prospect().okey) {
        <ion-accordion-group>
          <okr-prospect-files-accordion [prospect]="prospect()" [readOnly]="isReadOnly()" />
        </ion-accordion-group>
      }
    </ion-content>
  `,
})
export class ProspectEditModal {
  private readonly modalController = inject(ModalController);
  // direct inject, no store: the store dynamically imports this modal, importing it back would be circular
  protected readonly i18n = inject(I18nService).translateAll(PROSPECT_I18N_KEYS) as ProspectI18n;

  private readonly appStore = inject(AppStore);
  private readonly itemLabeler = createItemLabeler(inject(I18nService), inject(Injector));
  protected readonly stageList = computed(() => {
    const cat = this.appStore.tryGetCategory(PROSPECT_STAGE_CATEGORY);
    return stageOptions(cat, stageLabelsOf(this.i18n), this.itemLabeler(cat));
  });
  protected readonly sourceList = computed(() => {
    const cat = this.appStore.tryGetCategory(PROSPECT_SOURCE_CATEGORY);
    return sourceOptions(cat, sourceLabelsOf(this.i18n), this.itemLabeler(cat));
  });

  public readonly prospect = input.required<ProspectModel>();
  public readonly currentUser = input<UserModel | undefined>();
  public readonly tenantId = input.required<string>();
  public readonly allTags = input(DEFAULT_TAGS);
  public readonly readOnly = input(false);
  public readonly isPlatform = input(false);

  /**
   * The tenants that exist, for the milestone tenant select (platform only). `app-config` is world-readable
   * (firestore.rules), so one plain list read, as the AOC tenant list does. 'none' = no orderBy: the docs
   * have no `name` and an orderBy on a missing field would silently drop them.
   */
  private readonly tenantResource = resource({
    params: () => this.isPlatform(),
    loader: async ({ params }) => {
      if (!params) return [] as string[];
      const docs = await this.appStore.firestoreService.getDataOnce<{ okey?: string }>(AppConfigCollection, [], 'none');
      return docs.map((d) => d.okey ?? '').filter((id) => !!id).sort();
    },
  });
  protected readonly tenantIds = computed(() => this.tenantResource.hasValue() ? this.tenantResource.value() : []);
  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));

  protected formDirty = signal(false);
  protected formValid = signal(false);
  public formData = linkedSignal(() => safeStructuredClone(this.prospect()));
  protected showForm = signal(true);

  protected readonly headerTitle = computed(() =>
    this.prospect().okey ? this.i18n.form_title_edit() : this.i18n.form_title_new());
  protected showConfirmation = computed(() => this.formValid() && this.formDirty());
  protected readonly changeConfirmationI18n = computed(() => ({
    cancel: this.i18n.changeConfirmation_cancel(),
    save: this.i18n.changeConfirmation_ok(),
  } as ChangeConfirmationI18n));

  public async save(): Promise<void> {
    await dismissOverlay(this.modalController, this.formData(), 'confirm');
  }

  public cancel(): void {
    this.formDirty.set(false);
    this.formData.set(safeStructuredClone(this.prospect()));
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);   // fresh form → clears stale Vest state
  }

  protected onFormDataChange(formData: ProspectModel): void {
    this.formData.set(formData);
  }
}
