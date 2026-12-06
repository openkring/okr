import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { IonContent, ModalController } from '@ionic/angular';

import { CategoryListModel, PageModel, UserModel } from '@okr/shared-models';
import { ChangeConfirmation, ChangeConfirmationI18n, ErrorBanner, Header, StringListLabel } from '@okr/shared-ui';
import { coerceBoolean, safeStructuredClone } from '@okr/shared-util-core';

import { PageForm } from '@okr/cms-page-ui';
import { PageEditResult, PageMenuPlacement, PageMenuTarget, PlacementParentOption } from '@okr/cms-page-util';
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
            [placement]="placement()"
            (placementChange)="placement.set($event)"
            [appParentOptions]="appParentOptions()"
            [webParentOptions]="webParentOptions()"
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
  /** New page only: where «Ort» starts (the page list: 'app'). */
  public menuTarget = input<PageMenuTarget>('app');
  /** New page only: «Unter» choices of the app menu. */
  public appParentOptions = input<PlacementParentOption[]>([]);
  /** New page only: «Unter» choices of the website; empty when the tenant has no site. */
  public webParentOptions = input<PlacementParentOption[]>([]);
  protected isReadOnly = computed(() => coerceBoolean(this.readOnly()));

  // signals
  protected formDirty = signal(true);
  protected formValid = signal(false);
  protected showConfirmation = computed(() => this.formValid() && this.formDirty());
  public formData = linkedSignal(() => safeStructuredClone(this.page()));
  protected showForm = signal(true);
  /** The «Menüeintrag» card of a new page (spec 1.203 §5.5); ignored for an existing page. */
  protected placement = linkedSignal(() => this.initialPlacement());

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
    const page = this.formData();
    if (!page) return;
    const result: PageEditResult = page.okey ? { page } : { page, placement: this.placement() };
    await dismissOverlay(this.modalController, result, 'confirm');
  }

  public async cancel(): Promise<void> {
    this.formDirty.set(false);
    this.formData.set(safeStructuredClone(this.page()));  // reset the form
    this.placement.set(this.initialPlacement());
    // re-mount the form so its field state (touched, error notes) starts fresh
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);
  }

  /**
   * «Ort» from where the dialog was opened (Website only when the tenant has a site, App only when there is a
   * main menu), the first parent of that target, and the page title as the label.
   */
  private initialPlacement(): PageMenuPlacement {
    const page = this.page();
    const wanted = this.menuTarget();
    const target: PageMenuTarget =
      wanted === 'website' && this.webParentOptions().length > 0 ? 'website'
      : wanted !== 'none' && this.appParentOptions().length > 0 ? 'app'
      : 'none';
    const parents = target === 'website' ? this.webParentOptions() : target === 'app' ? this.appParentOptions() : [];
    return { target, parentId: parents[0]?.id ?? '', label: page.title || page.name };
  }

  /** Section keys may carry the @TID@ placeholder for the tenant. */
  private resolveKey(key: string): string {
    return key.replace('@TID@', this.store.tenantId());
  }

  protected onFormDataChange(formData: PageModel): void {
    this.formData.set(formData);
  }
}
