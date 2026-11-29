import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { CategoryItemModel, ListingModel, MarketplaceBoardModel } from '@okr/shared-models';
import { I18nService } from '@okr/shared-i18n';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { safeStructuredClone } from '@okr/shared-util-core';
import { MARKETPLACE_I18N_KEYS } from '@okr/social-marketplace-util';

import { ListingForm } from './listing.form';
import { resolveMarketplaceI18n } from './marketplace-i18n.util';

/** Creates or edits a listing; dismisses with `{ listing, files }` (the picked new pictures — uploading is the store's job). */
@Component({
  selector: 'okr-listing-edit-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, ListingForm, IonContent],
  template: `
    <okr-header [i18n]="{ title: headerTitle() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
      @if (formData(); as formData) {
        <okr-listing-form
          [formData]="formData"
          (formDataChange)="onFormDataChange($event)"
          [board]="board()"
          [i18n]="i18n()"
          [categories]="categories()"
          [imageUrls]="imageUrls()"
          [chooseTarget]="chooseTarget()"
          [showForm]="showForm()"
          (imagesChanged)="files.set($event)"
          (dirty)="formDirty.set($event)"
          (valid)="formValid.set($event)"
        />
      }
    </ion-content>
  `,
})
export class ListingEditModal {
  private readonly modalController = inject(ModalController);
  private readonly i18nSignals = inject(I18nService).translateAll(MARKETPLACE_I18N_KEYS);
  protected readonly i18n = computed(() => resolveMarketplaceI18n(this.i18nSignals));

  // inputs
  public readonly listing = input.required<ListingModel>();
  public readonly board = input.required<MarketplaceBoardModel>();
  public readonly categories = input<CategoryItemModel[]>([]);
  public readonly imageUrls = input<Record<string, string>>({});

  // signals
  protected readonly formDirty = signal(false);
  protected readonly formValid = signal(false);
  protected readonly formData = linkedSignal(() => safeStructuredClone(this.listing()));
  protected readonly showForm = signal(true);
  protected readonly files = signal<File[]>([]);

  // a new or draft listing may be published right away or kept as a draft
  protected readonly chooseTarget = computed(() => this.listing().state === 'draft');
  protected readonly headerTitle = computed(() => (this.listing().okey ? this.i18n().modal_edit_listing : this.i18n().new_listing));
  protected readonly showConfirmation = computed(() => this.formValid() && this.formDirty());
  protected readonly changeConfirmationI18n = computed(() => {
    const i18n = this.i18n();
    const save = !this.chooseTarget() ? i18n.board_save : this.formData()?.state === 'draft' ? i18n.save_draft : i18n.publish;
    return { cancel: i18n.action_cancel, save } as ChangeConfirmationI18n;
  });

  public async save(): Promise<void> {
    await dismissOverlay(this.modalController, { listing: this.formData(), files: this.files() }, 'confirm');
  }

  public cancel(): void {
    this.formDirty.set(false);
    this.formData.set(safeStructuredClone(this.listing()));
    this.files.set([]);
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);
  }

  protected onFormDataChange(formData: ListingModel): void {
    this.formData.set(formData);
  }
}
