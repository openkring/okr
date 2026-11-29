import { Component, computed, inject, input, model, Signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { IonCard, IonCardContent, IonCardHeader, IonCardSubtitle, IonCardTitle, IonCol, IonGrid, IonRow } from '@ionic/angular';
import { catchError, of } from 'rxjs';

import { CategoryListModel, MARKETPLACE_CONFIG_SHAPE, MarketplaceBoardModel, MarketplaceConfig } from '@okr/shared-models';
import { Checkbox, CheckboxI18n, NumberInput, NumberInputI18n, StringSelect, StringSelectI18n } from '@okr/shared-ui';
import { MarketplaceBoardService } from '@okr/social-marketplace-data-access';

interface MarketplaceConfigI18n {
  marketplace_title:                Signal<string>;
  marketplace_subtitle:             Signal<string>;
  marketplace_board_label:          Signal<string>;
  marketplace_board_helper:         Signal<string>;
  marketplace_category_label:       Signal<string>;
  marketplace_category_placeholder: Signal<string>;
  marketplace_category_helper:      Signal<string>;
  marketplace_max_label:            Signal<string>;
  marketplace_max_placeholder:      Signal<string>;
  marketplace_max_helper:           Signal<string>;
  marketplace_view_label:           Signal<string>;
  marketplace_view_helper:          Signal<string>;
  marketplace_view_list:            Signal<string>;
  marketplace_view_grid:            Signal<string>;
  marketplace_showNew_label:        Signal<string>;
  marketplace_showNew_helper:       Signal<string>;
}

/**
 * Configuration of a marketplace section (spec 1.183 §11.7): which board, an optional category of that board,
 * how many listings, list or grid, and whether «Neues Inserat» is offered. The board is picked from the tenant's
 * boards; its category list (`categoryListKey`) supplies the category choices.
 */
@Component({
  selector: 'okr-marketplace-config',
  standalone: true,
  imports: [
    StringSelect, NumberInput, Checkbox,
    IonCard, IonCardHeader, IonCardTitle, IonCardSubtitle, IonCardContent, IonGrid, IonRow, IonCol,
  ],
  styles: [`@media (width <= 600px) { ion-card { margin: 5px; } }`],
  template: `
    <ion-card>
      <ion-card-header>
        <ion-card-title>{{ i18n().marketplace_title() }}</ion-card-title>
        <ion-card-subtitle>{{ i18n().marketplace_subtitle() }}</ion-card-subtitle>
      </ion-card-header>
      <ion-card-content>
        <ion-grid>
          <ion-row>
            <ion-col size="12" size-md="6">
              <okr-string-select [i18n]="boardI18n()" [stringList]="boardKeys()" [labels]="boardNames()"
                                 [selectedString]="config().boardKey" (selectedStringChange)="patch({ boardKey: $event, categoryKey: '' })"
                                 [readOnly]="readOnly()" />
            </ion-col>
            @if (categoryNames().length > 1) {
              <ion-col size="12" size-md="6">
                <okr-string-select [i18n]="categoryI18n()" [stringList]="categoryValues()" [labels]="categoryNames()"
                                   [selectedString]="config().categoryKey" (selectedStringChange)="patch({ categoryKey: $event })"
                                   [readOnly]="readOnly()" />
              </ion-col>
            }
            <ion-col size="12" size-md="6">
              <okr-number-input [i18n]="maxItemsI18n()" [value]="config().maxItems" (valueChange)="patch({ maxItems: $event })"
                                [integer]="true" [min]="1" [readOnly]="readOnly()" [showHelper]="true" />
            </ion-col>
            <ion-col size="12" size-md="6">
              <okr-string-select [i18n]="viewI18n()" [stringList]="viewValues" [labels]="viewLabels()"
                                 [selectedString]="config().view" (selectedStringChange)="onViewChange($event)"
                                 [readOnly]="readOnly()" />
            </ion-col>
            <ion-col size="12" size-md="6">
              <okr-checkbox [i18n]="showNewI18n()" [checked]="config().showNewButton"
                            (checkedChange)="patch({ showNewButton: $event })" [showHelper]="true" [readOnly]="readOnly()" />
            </ion-col>
          </ion-row>
        </ion-grid>
      </ion-card-content>
    </ion-card>
  `,
})
export class MarketplaceConfiguration {
  private readonly boardService = inject(MarketplaceBoardService);

  public formData = model.required<MarketplaceConfig>();
  public readonly readOnly = input(true);
  public readonly i18n = input.required<MarketplaceConfigI18n>();
  public readonly tenantId = input.required<string>();
  /** the tenant's category lists; the picked board's `categoryListKey` names one by okey or by name */
  public readonly categoryLists = input<CategoryListModel[]>([]);

  protected readonly viewValues = ['list', 'grid'];

  /** older sections lack fields: fall back to the shape's defaults */
  protected readonly config = computed<MarketplaceConfig>(() => {
    const c = this.formData();
    return {
      boardKey: c?.boardKey ?? MARKETPLACE_CONFIG_SHAPE.boardKey,
      categoryKey: c?.categoryKey ?? MARKETPLACE_CONFIG_SHAPE.categoryKey,
      maxItems: c?.maxItems ?? MARKETPLACE_CONFIG_SHAPE.maxItems,
      view: c?.view ?? MARKETPLACE_CONFIG_SHAPE.view,
      showNewButton: c?.showNewButton ?? MARKETPLACE_CONFIG_SHAPE.showNewButton,
    };
  });

  private readonly boardsResource = rxResource({
    params: () => ({ tenantId: this.tenantId() }),
    stream: ({ params }) => this.boardService.list(params.tenantId).pipe(catchError(() => of([] as MarketplaceBoardModel[]))),
  });
  private readonly boards = computed(() => this.boardsResource.value() ?? []);
  protected readonly boardKeys = computed(() => this.boards().map((b) => b.okey));
  protected readonly boardNames = computed(() => this.boards().map((b) => b.name));

  /** the picked board's category list: `categoryListKey` names it by okey or by name; '' = no categories */
  private readonly categoryItems = computed(() => {
    const key = this.boards().find((b) => b.okey === this.config().boardKey)?.categoryListKey;
    if (!key) return [];
    const list = this.categoryLists().find((c) => c.okey === key) ?? this.categoryLists().find((c) => c.name === key);
    return list?.items ?? [];
  });
  /** '' (all categories) first */
  protected readonly categoryValues = computed(() => ['', ...this.categoryItems().map((i) => i.name)]);
  protected readonly categoryNames = computed(() => this.categoryItems().length === 0 ? [] : [this.i18n().marketplace_category_placeholder(), ...this.categoryItems().map((i) => i.name)]);

  protected readonly viewLabels = computed(() => [this.i18n().marketplace_view_list(), this.i18n().marketplace_view_grid()]);

  protected readonly boardI18n = computed(() => ({
    name: 'boardKey', label: this.i18n().marketplace_board_label(), helper: this.i18n().marketplace_board_helper(),
  } as StringSelectI18n));
  protected readonly categoryI18n = computed(() => ({
    name: 'categoryKey', label: this.i18n().marketplace_category_label(), helper: this.i18n().marketplace_category_helper(),
  } as StringSelectI18n));
  protected readonly viewI18n = computed(() => ({
    name: 'view', label: this.i18n().marketplace_view_label(), helper: this.i18n().marketplace_view_helper(),
  } as StringSelectI18n));
  protected readonly maxItemsI18n = computed(() => ({
    name: 'maxItems', label: this.i18n().marketplace_max_label(),
    placeholder: this.i18n().marketplace_max_placeholder(), helper: this.i18n().marketplace_max_helper(),
  } as NumberInputI18n));
  protected readonly showNewI18n = computed(() => ({
    name: 'showNewButton', label: this.i18n().marketplace_showNew_label(), helper: this.i18n().marketplace_showNew_helper(),
  } as CheckboxI18n));

  protected onViewChange(value: string): void {
    if (value === 'list' || value === 'grid') this.patch({ view: value });
  }

  protected patch(changes: Partial<MarketplaceConfig>): void {
    this.formData.set({ ...this.config(), ...changes });
  }
}
