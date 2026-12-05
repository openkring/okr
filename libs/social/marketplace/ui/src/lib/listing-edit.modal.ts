import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { CategoryItemModel, ListingModel, MarketplaceBoardModel, ResourceModel } from '@okr/shared-models';
import { I18nService } from '@okr/shared-i18n';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { safeStructuredClone } from '@okr/shared-util-core';
import { MARKETPLACE_I18N_KEYS } from '@okr/social-marketplace-util';

import { ListingForm } from './listing.form';
import { resolveMarketplaceI18n } from './marketplace-i18n.util';

/**
 * Creates or edits a listing; dismisses with `{ listing, item, files }` — the listing's own item (D11) and the picked
 * new pictures (uploading and saving the item are the store's job).
 */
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
          [item]="itemData()"
          (itemChange)="itemData.set($event)"
          [linkedItem]="linkedItem()"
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
  /** the listing's own item, or a fresh one (newMarketplaceItem) */
  public readonly item = input.required<ResourceModel>();
  /** set when a board admin linked the listing to a club resource */
  public readonly linkedItem = input<ResourceModel | undefined>(undefined);
  public readonly board = input.required<MarketplaceBoardModel>();
  public readonly categories = input<CategoryItemModel[]>([]);
  public readonly imageUrls = input<Record<string, string>>({});

  // signals
  protected readonly formDirty = signal(false);
  protected readonly formValid = signal(false);
  protected readonly formData = linkedSignal(() => safeStructuredClone(this.listing()));
  protected readonly itemData = linkedSignal(() => safeStructuredClone(this.item()));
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
    await dismissOverlay(this.modalController, { listing: this.formData(), item: this.itemData(), files: this.files() }, 'confirm');
  }

  public cancel(): void {
    this.formDirty.set(false);
    this.formData.set(safeStructuredClone(this.listing()));
    this.itemData.set(safeStructuredClone(this.item()));
    this.files.set([]);
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);
  }

  protected onFormDataChange(formData: ListingModel): void {
    this.formData.set(formData);
  }
}
