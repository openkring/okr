import { Component, computed, effect, input, linkedSignal, model, output, signal, untracked } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonCol, IonGrid, IonIcon, IonLabel, IonNote, IonRow, IonSegment, IonSegmentButton } from '@ionic/angular';

import { SHORT_NAME_LENGTH } from '@okr/shared-constants';
import { CategoryItemModel, CategoryListModel, Handover, ListingModel, MarketplaceBoardModel, OfferKind, PriceKind, PricePeriod, ResourceModel } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { CategorySelect, DateInput, DateInputI18n, ErrorNote, FileInput, FileInputI18n, ImgDirective, NumberInput, NumberInputI18n, TextareaInput, TextareaInputI18n, TextInput, TextInputI18n } from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { coerceBoolean, type FileSource } from '@okr/shared-util-core';
import {
  ITEM_DIMENSION_MAX_CM,
  ITEM_WEIGHT_MAX_KG,
  itemDetailRows,
  itemValidations,
  LISTING_DESCRIPTION_MAX,
  LISTING_TITLE_MAX,
  listingValidations,
  MarketplaceI18n,
  normalizeListing,
  parsePriceInput,
} from '@okr/social-marketplace-util';

type Option<T extends string> = { value: T; label: string };

/** The listing form of a board (spec 1.183 §11.2). No save button: the parent's change-confirmation drives saving. */
@Component({
  selector: 'okr-listing-form',
  standalone: true,
  imports: [
    ErrorNote, TextInput, TextareaInput, NumberInput, DateInput, CategorySelect, FileInput, ImgDirective, SvgIconPipe,
    IonGrid, IonRow, IonCol, IonCard, IonCardContent, IonSegment, IonSegmentButton, IonLabel, IonNote, IonIcon,
  ],
  styles: [`
    @media (width <= 600px) { ion-card { margin: 5px; } }
    .group-label { display: block; padding: 8px 16px 0; }
    .item-row { display: flex; justify-content: space-between; gap: 16px; padding: 4px 16px; }
    ion-segment { margin: 4px 0; }
    .photos { display: flex; flex-wrap: wrap; gap: 8px; padding: 8px 16px; }
    .photo { position: relative; width: 72px; height: 72px; border-radius: 8px; overflow: hidden; background: var(--ion-color-light); }
    .photo img { width: 100%; height: 100%; object-fit: cover; }
    .photo ion-icon { position: absolute; top: 2px; right: 2px; font-size: 20px; cursor: pointer; color: var(--ion-color-danger); background: var(--ion-background-color); border-radius: 50%; }
  `],
  template: `
    @if (showForm()) {
      <form novalidate>
        <ion-card>
          <ion-card-content class="ion-no-padding">
            <ion-grid>
              @if (boardHasBothDirections()) {
                <ion-row>
                  <ion-col size="12">
                    <ion-segment [value]="direction()" [disabled]="isReadOnly()" (ionChange)="onFieldChange('direction', $any($event.detail.value))">
                      <ion-segment-button value="offer"><ion-label>{{ i18n().form_direction_offer }}</ion-label></ion-segment-button>
                      <ion-segment-button value="request"><ion-label>{{ i18n().form_direction_request }}</ion-label></ion-segment-button>
                    </ion-segment>
                  </ion-col>
                </ion-row>
              }
              @if (!isRequest() && offerKindOptions().length > 1) {
                <ion-row>
                  <ion-col size="12">
                    <ion-note class="group-label">{{ i18n().what_to_offer }}</ion-note>
                    <ion-segment [value]="offerKind()" [disabled]="isReadOnly()" (ionChange)="onFieldChange('offerKind', $any($event.detail.value))">
                      @for (option of offerKindOptions(); track option.value) {
                        <ion-segment-button [value]="option.value"><ion-label>{{ option.label }}</ion-label></ion-segment-button>
                      }
                    </ion-segment>
                  </ion-col>
                </ion-row>
              }
              <ion-row>
                <ion-col size="12">
                  <okr-text-input [i18n]="titleI18n()" [value]="title()" (valueChange)="onFieldChange('title', $event)"
                    [autofocus]="true" [maxLength]="titleLength" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="titleErrors()" />
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12">
                  <okr-textarea-input [i18n]="descriptionI18n()" [value]="description()" (valueChange)="onFieldChange('description', $event)"
                    [maxLength]="descriptionLength" [readOnly]="isReadOnly()" [errors]="descriptionErrors()" />
                </ion-col>
              </ion-row>
              <!-- «Objekt»: the listing's item (spec 1.183 §6.9, D11) -->
              <ion-row>
                <ion-col size="12">
                  <ion-note class="group-label">{{ i18n().item_section }}</ion-note>
                </ion-col>
              </ion-row>
              @if (linkedItem(); as linked) {
                <ion-row>
                  <ion-col size="12">
                    <ion-note class="group-label">{{ i18n().item_linked_hint }} {{ linked.name }}</ion-note>
                    @for (row of linkedRows(); track row.key) {
                      <div class="item-row"><ion-label>{{ row.key }}</ion-label><ion-label>{{ row.value }}</ion-label></div>
                    }
                  </ion-col>
                </ion-row>
              } @else {
                <ion-row>
                  <ion-col size="12" size-md="6">
                    <okr-text-input [i18n]="brandI18n()" [value]="item().brand ?? ''" (valueChange)="onItemChange('brand', $event)"
                      [maxLength]="shortNameLength" [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="brandErrors()" />
                  </ion-col>
                  <ion-col size="12" size-md="6">
                    <okr-text-input [i18n]="modelI18n()" [value]="item().model ?? ''" (valueChange)="onItemChange('model', $event)"
                      [maxLength]="shortNameLength" [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="modelErrors()" />
                  </ion-col>
                </ion-row>
                <ion-row>
                  <ion-col size="12" size-md="3">
                    <okr-number-input [i18n]="lengthI18n()" [value]="item().length ?? 0" (valueChange)="onItemChange('length', $event)"
                      [min]="0" [max]="dimensionMax" [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="lengthErrors()" />
                  </ion-col>
                  <ion-col size="12" size-md="3">
                    <okr-number-input [i18n]="widthI18n()" [value]="item().width ?? 0" (valueChange)="onItemChange('width', $event)"
                      [min]="0" [max]="dimensionMax" [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="widthErrors()" />
                  </ion-col>
                  <ion-col size="12" size-md="3">
                    <okr-number-input [i18n]="heightI18n()" [value]="item().height ?? 0" (valueChange)="onItemChange('height', $event)"
                      [min]="0" [max]="dimensionMax" [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="heightErrors()" />
                  </ion-col>
                  <ion-col size="12" size-md="3">
                    <okr-number-input [i18n]="weightI18n()" [value]="item().weight ?? 0" (valueChange)="onItemChange('weight', $event)"
                      [min]="0" [max]="weightMax" [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="weightErrors()" />
                  </ion-col>
                </ion-row>
                @for (propertyKey of board().propertyFields; track propertyKey) {
                  <ion-row>
                    <ion-col size="12" size-md="6">
                      <okr-text-input [i18n]="propertyI18n(propertyKey)" [value]="propertyValue(propertyKey)"
                        (valueChange)="onPropertyChange(propertyKey, $event)" [maxLength]="shortNameLength" [readOnly]="isReadOnly()" />
                    </ion-col>
                  </ion-row>
                }
                <ion-row>
                  <ion-col size="12">
                    <okr-error-note [errors]="dataErrors()" />
                  </ion-col>
                </ion-row>
              }
              @if (categories().length > 0) {
                <ion-row>
                  <ion-col size="12" size-md="6">
                    <okr-cat-select [category]="categoryList()" [selectedItemName]="categoryKey()"
                      (selectedItemNameChange)="onFieldChange('categoryKey', $event)"
                      [fieldStyle]="true" [label]="i18n().field_category" [readOnly]="isReadOnly()" />
                  </ion-col>
                </ion-row>
              }
              @if (priceKindOptions().length > 1) {
                <ion-row>
                  <ion-col size="12">
                    <ion-note class="group-label">{{ i18n().field_price }}</ion-note>
                    <ion-segment [value]="priceKind()" [disabled]="isReadOnly()" (ionChange)="onFieldChange('priceKind', $any($event.detail.value))">
                      @for (option of priceKindOptions(); track option.value) {
                        <ion-segment-button [value]="option.value"><ion-label>{{ option.label }}</ion-label></ion-segment-button>
                      }
                    </ion-segment>
                  </ion-col>
                </ion-row>
              }
              @if (showAmount()) {
                <ion-row>
                  <ion-col size="12" size-md="6">
                    <okr-text-input [i18n]="amountI18n()" [value]="priceText()" (valueChange)="onPriceChange($event)"
                      inputMode="decimal" [maxLength]="amountLength" [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="priceErrors()" />
                  </ion-col>
                  @if (isRent()) {
                    <ion-col size="12" size-md="6">
                      <ion-note class="group-label">{{ i18n().field_price_period }}</ion-note>
                      <ion-segment [value]="pricePeriod()" [disabled]="isReadOnly()" (ionChange)="onFieldChange('pricePeriod', $any($event.detail.value))">
                        @for (option of periodOptions(); track option.value) {
                          <ion-segment-button [value]="option.value"><ion-label>{{ option.label }}</ion-label></ion-segment-button>
                        }
                      </ion-segment>
                    </ion-col>
                  }
                </ion-row>
              }
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-date-input [i18n]="availableFromI18n()" [storeDate]="availableFrom()"
                    (storeDateChange)="onFieldChange('availableFrom', $event)" [showHelper]="false" [readOnly]="isReadOnly()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-date-input [i18n]="availableUntilI18n()" [storeDate]="availableUntil()"
                    (storeDateChange)="onFieldChange('availableUntil', $event)" [showHelper]="false" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="availableUntilErrors()" />
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="locationI18n()" [value]="locationText()" (valueChange)="onFieldChange('locationText', $event)"
                    [showHelper]="true" [readOnly]="isReadOnly()" />
                </ion-col>
              </ion-row>
              @if (handoverOptions().length > 1) {
                <ion-row>
                  <ion-col size="12">
                    <ion-note class="group-label">{{ i18n().handover }}</ion-note>
                    <ion-segment [value]="handover()" [disabled]="isReadOnly()" (ionChange)="onFieldChange('handover', $any($event.detail.value))">
                      @for (option of handoverOptions(); track option.value) {
                        <ion-segment-button [value]="option.value"><ion-label>{{ option.label }}</ion-label></ion-segment-button>
                      }
                    </ion-segment>
                  </ion-col>
                </ion-row>
              }
            </ion-grid>
          </ion-card-content>
        </ion-card>

        @if (board().maxImages > 0) {
          <ion-card>
            <ion-card-content class="ion-no-padding">
              @if (existingImages().length > 0) {
                <div class="photos">
                  @for (key of existingImages(); track key) {
                    <div class="photo">
                      @if (imageUrls()[key]) {
                        <img okrImg [src]="imageUrls()[key]" alt="" />
                      }
                      @if (!isReadOnly()) {
                        <ion-icon src="{{ 'cancel-circle' | svgIcon }}" [attr.aria-label]="i18n().photo_remove" (click)="removeImage(key)" />
                      }
                    </div>
                  }
                </div>
              }
              <okr-file-input [i18n]="photosI18n()" preset="image" [sources]="imageSources" [max]="imageRoom()" [multiple]="true"
                [files]="newFiles()" (filesChange)="onFilesChange($event)" [readOnly]="isReadOnly() || imageRoom() === 0" />
              <ion-note class="group-label">{{ i18n().photo_count }}: {{ imageTotal() }} / {{ board().maxImages }}</ion-note>
              <okr-error-note [errors]="imageErrors()" />
            </ion-card-content>
          </ion-card>
        }

        @if (chooseTarget()) {
          <ion-card>
            <ion-card-content class="ion-no-padding">
              <ion-note class="group-label">{{ i18n().field_target }}</ion-note>
              <ion-segment [value]="state() === 'draft' ? 'draft' : 'open'" [disabled]="isReadOnly()" (ionChange)="onFieldChange('state', $any($event.detail.value))">
                <ion-segment-button value="open"><ion-label>{{ i18n().publish }}</ion-label></ion-segment-button>
                <ion-segment-button value="draft"><ion-label>{{ i18n().save_draft }}</ion-label></ion-segment-button>
              </ion-segment>
            </ion-card-content>
          </ion-card>
        }
      </form>
    }
  `,
})
export class ListingForm {
  /** kept in step with the caps the Vest suite enforces on these fields */
  protected readonly titleLength = LISTING_TITLE_MAX;
  protected readonly descriptionLength = LISTING_DESCRIPTION_MAX;
  protected readonly amountLength = 10;
  protected readonly shortNameLength = SHORT_NAME_LENGTH;
  protected readonly dimensionMax = ITEM_DIMENSION_MAX_CM;
  protected readonly weightMax = ITEM_WEIGHT_MAX_KG;
  protected readonly imageSources: readonly FileSource[] = ['upload', 'gallery', 'camera', 'clipboard'];

  // inputs
  public formData = model.required<ListingModel>();
  /** the listing's own item (D11); ignored while `linkedItem` is set */
  public item = model.required<ResourceModel>();
  /** a club resource a board admin linked the listing to: shown read-only instead of the item inputs */
  public readonly linkedItem = input<ResourceModel | undefined>(undefined);
  public readonly board = input.required<MarketplaceBoardModel>();
  public readonly i18n = input.required<MarketplaceI18n>();
  public readonly categories = input<CategoryItemModel[]>([]);
  /** urls of the images already stored, by image key — shown as thumbnails */
  public readonly imageUrls = input<Record<string, string>>({});
  /** true: the author may pick «Veröffentlichen» or «Als Entwurf speichern» (new or draft listing) */
  public readonly chooseTarget = input(false);
  public readonly readOnly = input(false);
  public readonly showForm = input(true);

  // outputs
  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();
  public readonly imagesChanged = output<File[]>();

  // signal form — the suite also needs the board (maxImages), which validateVestTree does not pass
  private readonly suiteWithContext = (model: ListingModel) => listingValidations(model, this.board());
  protected readonly listingForm = form(this.formData, (path) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    validateVestTree(path, this.suiteWithContext as any),
  );
  private readonly validationResult = vestErrors(this.listingForm);
  protected readonly titleErrors = computed(() => this.validationResult().getErrors('title'));
  protected readonly descriptionErrors = computed(() => this.validationResult().getErrors('description'));
  protected readonly priceErrors = computed(() => this.validationResult().getErrors('price'));
  protected readonly availableUntilErrors = computed(() => this.validationResult().getErrors('availableUntil'));

  // the item has its own signal form and Vest suite (itemValidations)
  protected readonly itemForm = form(this.item, (path) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    validateVestTree(path, itemValidations as any),
  );
  private readonly itemResult = vestErrors(this.itemForm);
  protected readonly brandErrors = computed(() => this.itemResult().getErrors('brand'));
  protected readonly modelErrors = computed(() => this.itemResult().getErrors('model'));
  protected readonly lengthErrors = computed(() => this.itemResult().getErrors('length'));
  protected readonly widthErrors = computed(() => this.itemResult().getErrors('width'));
  protected readonly heightErrors = computed(() => this.itemResult().getErrors('height'));
  protected readonly weightErrors = computed(() => this.itemResult().getErrors('weight'));
  protected readonly dataErrors = computed(() => this.itemResult().getErrors('data'));
  protected readonly itemValid = computed(() => this.linkedItem() !== undefined || this.itemForm().valid());
  protected readonly linkedRows = computed(() => {
    const i18n = this.i18n();
    const labels = { brand: i18n.item_brand, model: i18n.item_model, size: i18n.item_size, weight: i18n.item_weight_row };
    return itemDetailRows(this.linkedItem(), this.board(), this.formData(), labels);
  });

  // new pictures picked in this session; uploading is the store's job
  protected readonly newFiles = signal<File[]>([]);
  protected readonly existingImages = computed(() => this.formData()?.imageKeys ?? []);
  /** how many more pictures the board's cap still allows */
  protected readonly imageRoom = computed(() => Math.max(0, this.board().maxImages - this.existingImages().length));
  protected readonly imageTotal = computed(() => this.existingImages().length + this.newFiles().length);
  protected readonly tooManyNewImages = computed(() => this.imageTotal() > this.board().maxImages);
  protected readonly imageErrors = computed(() => {
    const errors = this.validationResult().getErrors('imageKeys');
    return errors.length === 0 && this.tooManyNewImages() ? [this.i18n().validation_too_many_images] : errors;
  });

  // the price is typed in CHF and stored in minor units; the text is seeded once per listing
  protected readonly priceText = linkedSignal<string, string>({
    source: () => this.formData()?.okey ?? '',
    computation: () => {
      const price = this.formData()?.price ?? 0;
      return price > 0 ? String(price / 100) : '';
    },
  });

  constructor() {
    // the parent hides the form to discard an edit (cancel): drop the local state that is not part of formData
    effect(() => {
      if (this.showForm()) return;
      untracked(() => {
        this.newFiles.set([]);
        const price = this.formData()?.price ?? 0;
        this.priceText.set(price > 0 ? String(price / 100) : '');
      });
    });
    effect(() => this.valid.emit(this.listingForm().valid() && this.itemValid() && !this.tooManyNewImages()));
  }

  // field accessors
  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  protected readonly title = computed(() => this.formData()?.title ?? '');
  protected readonly description = computed(() => this.formData()?.description ?? '');
  protected readonly categoryKey = computed(() => this.formData()?.categoryKey ?? '');
  protected readonly offerKind = computed(() => this.formData()?.offerKind ?? 'sell');
  protected readonly direction = computed(() => this.formData()?.direction ?? 'offer');
  protected readonly isRequest = computed(() => this.direction() === 'request');
  protected readonly boardHasBothDirections = computed(() => (this.board().directions ?? ['offer']).length > 1);
  protected readonly priceKind = computed(() => this.formData()?.priceKind ?? 'free');
  protected readonly pricePeriod = computed(() => this.formData()?.pricePeriod ?? '');
  protected readonly availableFrom = computed(() => this.formData()?.availableFrom ?? '');
  protected readonly availableUntil = computed(() => this.formData()?.availableUntil ?? '');
  protected readonly locationText = computed(() => this.formData()?.locationText ?? '');
  protected readonly handover = computed(() => this.formData()?.handover ?? 'pickup');
  protected readonly state = computed(() => this.formData()?.state ?? 'draft');

  protected readonly categoryList = computed(() => {
    const list = new CategoryListModel(this.board().tenants[0] ?? '');
    list.items = this.categories();
    return list;
  });

  // the price fields follow the offer kind: giving away or lending is always free (see normalizeListing); a request has no offer kind
  protected readonly isFreeOffer = computed(() => !this.isRequest() && (this.offerKind() === 'giveAway' || this.offerKind() === 'lend'));
  protected readonly isRent = computed(() => !this.isRequest() && this.offerKind() === 'rent');
  protected readonly showAmount = computed(() => !this.isFreeOffer() && (this.priceKind() === 'fixed' || this.priceKind() === 'negotiable'));

  protected readonly offerKindOptions = computed<Option<OfferKind>[]>(() => {
    const labels: Record<OfferKind, string> = {
      sell: this.i18n().offer_kind_sell,
      lend: this.i18n().offer_kind_lend,
      rent: this.i18n().offer_kind_rent,
      giveAway: this.i18n().offer_kind_give_away,
    };
    return this.board().offerKinds.map((value) => ({ value, label: labels[value] }));
  });
  protected readonly priceKindOptions = computed<Option<PriceKind>[]>(() => {
    if (this.isFreeOffer()) return [];
    const i18n = this.i18n();
    const all: Option<PriceKind>[] = [
      { value: 'fixed', label: i18n.price_kind_fixed },
      { value: 'negotiable', label: i18n.price_kind_negotiable },
      { value: 'onRequest', label: i18n.price_kind_on_request },
      { value: 'free', label: i18n.price_kind_free },
    ];
    return all;
  });
  protected readonly periodOptions = computed<Option<PricePeriod>[]>(() => [
    { value: 'hour', label: this.i18n().price_period_hour },
    { value: 'day', label: this.i18n().price_period_day },
    { value: 'week', label: this.i18n().price_period_week },
    { value: 'month', label: this.i18n().price_period_month },
  ]);
  protected readonly handoverOptions = computed<Option<Handover>[]>(() => {
    const labels: Record<Handover, string> = {
      pickup: this.i18n().handover_pickup,
      selfDismantle: this.i18n().handover_self_dismantle,
      delivery: this.i18n().handover_delivery,
      shipping: this.i18n().handover_shipping,
    };
    return this.board().handovers.map((value) => ({ value, label: labels[value] }));
  });

  // per-field i18n for the shared/ui primitives
  protected readonly titleI18n = computed(() => ({ name: 'title', label: this.i18n().field_title, placeholder: '', helper: '' }) as TextInputI18n);
  protected readonly descriptionI18n = computed(() => ({ name: 'description', label: this.i18n().field_description, placeholder: '' }) as TextareaInputI18n);
  protected readonly amountI18n = computed(() => ({ name: 'price', label: this.i18n().field_amount, placeholder: '', helper: '' }) as TextInputI18n);
  protected readonly availableFromI18n = computed(() => ({ name: 'availableFrom', label: this.i18n().field_available_from, placeholder: '' }) as DateInputI18n);
  protected readonly availableUntilI18n = computed(() => ({ name: 'availableUntil', label: this.i18n().field_available_until, placeholder: '' }) as DateInputI18n);
  protected readonly locationI18n = computed(() => ({ name: 'locationText', label: this.i18n().field_location, placeholder: '', helper: this.i18n().location_hint }) as TextInputI18n);
  protected readonly photosI18n = computed(() => ({ name: 'photos', label: this.i18n().field_photos }) as FileInputI18n);
  protected readonly brandI18n = computed(() => ({ name: 'brand', label: this.i18n().item_brand, placeholder: '', helper: '' }) as TextInputI18n);
  protected readonly modelI18n = computed(() => ({ name: 'model', label: this.i18n().item_model, placeholder: '', helper: '' }) as TextInputI18n);
  protected readonly lengthI18n = computed(() => ({ name: 'length', label: this.i18n().item_length, placeholder: '', helper: '' }) as NumberInputI18n);
  protected readonly widthI18n = computed(() => ({ name: 'width', label: this.i18n().item_width, placeholder: '', helper: '' }) as NumberInputI18n);
  protected readonly heightI18n = computed(() => ({ name: 'height', label: this.i18n().item_height, placeholder: '', helper: '' }) as NumberInputI18n);
  protected readonly weightI18n = computed(() => ({ name: 'weight', label: this.i18n().item_weight, placeholder: '', helper: '' }) as NumberInputI18n);
  protected propertyI18n(key: string): TextInputI18n {
    return { name: key, label: key, placeholder: '', helper: '' };
  }

  protected propertyValue(key: string): string {
    const found = (this.item()?.data ?? []).find((p) => p.key === key);
    return found ? String(found.value ?? '') : '';
  }

  // changes go through normalizeListing so the price rules of the offer kind stay true (free → price 0, no period unless rent)
  protected onFieldChange(fieldName: string, fieldValue: unknown): void {
    this.dirty.emit(true);
    this.formData.update((vm) => {
      const next = normalizeListing({ ...vm, [fieldName]: fieldValue }, this.board());
      if (next.price === 0 && next.priceKind !== 'fixed' && next.priceKind !== 'negotiable') this.priceText.set('');
      return next;
    });
  }

  protected onPriceChange(text: string): void {
    this.priceText.set(text);
    const minor = parsePriceInput(text);
    this.onFieldChange('price', minor ?? 0);
  }

  protected onItemChange(fieldName: keyof ResourceModel, fieldValue: unknown): void {
    this.dirty.emit(true);
    this.item.update((vm) => ({ ...vm, [fieldName]: fieldValue }));
  }

  /** a board property field lives in the item's `data` (D11); an empty value drops the entry */
  protected onPropertyChange(key: string, value: string): void {
    const others = (this.item()?.data ?? []).filter((p) => p.key !== key);
    this.onItemChange('data', value ? [...others, { key, value }] : others);
  }

  protected removeImage(key: string): void {
    this.onFieldChange('imageKeys', this.existingImages().filter((k) => k !== key));
  }

  protected onFilesChange(files: File[]): void {
    this.dirty.emit(true);
    this.newFiles.set(files);
    this.imagesChanged.emit(files);
  }
}
