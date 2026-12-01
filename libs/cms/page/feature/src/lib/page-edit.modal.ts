import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { IonContent, ModalController } from '@ionic/angular';

import { CategoryListModel, PageModel, UserModel } from '@okr/shared-models';
import { ChangeConfirmation, ChangeConfirmationI18n, ErrorBanner, Header, StringListLabel } from '@okr/shared-ui';
import { coerceBoolean, safeStructuredClone } from '@okr/shared-util-core';

import { PageForm } from '@okr/cms-page-ui';
import { dismissOverlay, resourceParams } from '@okr/shared-util-angular';
import { SectionService } from '@okr/cms-section-data-access';
import { PageStore } from './page.store';
import { AppStore } from '@okr/shared-feature';

@Component({
  selector: 'okr-page-edit-modal',
  standalone: true,
  imports: [
    Header, ChangeConfirmation, ErrorBanner,
    PageForm,
    IonContent
  ],
  providers: [PageStore],
  template: `
    <okr-header [i18n]="{ title: headerTitle() }" [isModal]="true" />
    @if(showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <okr-error-banner [message]="store.errorMessage()" (dismiss)="store.clearError()" />
    <ion-content class="ion-no-padding">
      @if(currentUser(); as currentUser) {
        @if(formData(); as formData) {
          <okr-page-form
            [i18n]="store.i18n"
            [formData]="formData"
            (formDataChange)="onFormDataChange($event)"
            [currentUser]="currentUser"
            [showForm]="showForm()"
            [types]="types()"
            [states]="states()"
            [allTags]="allTags()"
            [tenantId]="store.tenantId()"
            [websiteUrl]="websiteUrl()"
            [sectionLabels]="sectionLabels()"
            [readOnly]="isReadOnly()"
            (dirty)="formDirty.set($event)"
            (valid)="formValid.set($event)"
          />
        }
      }
    </ion-content>
  `,
})
export class PageEditModal {
  private modalController = inject(ModalController);
  protected readonly store = inject(PageStore);

  // inputs
  public page = input.required<PageModel>();
  public currentUser = input.required<UserModel>();
  public tags = input<string>('');
  /** When set, the tag vocabulary is read live, so a value added via «Werte bearbeiten» validates at once. */
  public tagModel = input<string>('');
  private readonly appStore = inject(AppStore);
  protected readonly allTags = computed(() => this.tagModel() ? this.appStore.getTags(this.tagModel()) : this.tags());
  public roles = input.required<CategoryListModel>();
  public types = input.required<CategoryListModel>();
  public states = input.required<CategoryListModel>();
  /** Set by the website sitemap; shows the page's public address read-only with a copy button. */
  public websiteUrl = input<string | undefined>();
  public readOnly = input<boolean>(true);
  protected isReadOnly = computed(() => coerceBoolean(this.readOnly()));

  // signals
  protected formDirty = signal(true);
  protected formValid = signal(false);
  protected showConfirmation = computed(() => this.formValid() && this.formDirty());
  public formData = linkedSignal(() => safeStructuredClone(this.page()));
  protected showForm = signal(true);

  // the sections of the page, to show title/subtitle and type/key instead of the bare section key
  private readonly sectionService = inject(SectionService);
  private readonly sectionsResource = rxResource({
    params: resourceParams(() => ({ keys: (this.formData()?.sections ?? []).map(key => this.resolveKey(key)).join(',') })),
    stream: ({ params }) => this.sectionService.searchByKeys(params.keys ? params.keys.split(',') : [])
  });
  protected readonly sectionLabels = computed(() => {
    const byKey = new Map((this.sectionsResource.value() ?? []).map(section => [section.okey, section]));
    const labels: Record<string, StringListLabel> = {};
    for (const key of this.formData()?.sections ?? []) {
      const section = byKey.get(this.resolveKey(key));
      if (section) {
        labels[key] = { title: section.title || section.name, subTitle: section.subTitle, meta: [section.type, key] };
      }
    }
    return labels;
  });

  // derived signals
  protected headerTitle = computed(() => this.store.getTitleLabel(this.isReadOnly(), this.page()?.okey));
  protected readonly changeConfirmationI18n = computed(() => ({ cancel: this.store.i18n.cancel(), save: this.store.i18n.save()} as ChangeConfirmationI18n));

  /******************************* actions *************************************** */
  public async save(): Promise<void> {
    await dismissOverlay(this.modalController, this.formData(), 'confirm');  
  }

  public async cancel(): Promise<void> {
    this.formDirty.set(false);
    this.formData.set(safeStructuredClone(this.page()));  // reset the form
    // re-mount the form so its field state (touched, error notes) starts fresh
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);
  }

  /** Section keys may carry the @TID@ placeholder for the tenant. */
  private resolveKey(key: string): string {
    return key.replace('@TID@', this.store.tenantId());
  }

  protected onFormDataChange(formData: PageModel): void {
    this.formData.set(formData);
  }
}
