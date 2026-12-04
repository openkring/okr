import { Component, computed, inject, input, model, Signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { IonCard, IonCardContent, IonCardHeader, IonCardSubtitle, IonCardTitle, IonCol, IonGrid, IonRow } from '@ionic/angular';
import { combineLatest, of } from 'rxjs';

import { CategoryListModel, UHU_LIBRARY_CONFIG_SHAPE, UhuLibraryConfig } from '@okr/shared-models';
import { I18nService } from '@okr/shared-i18n';
import { CheckboxGroup, CheckboxGroupI18n, NumberInput, NumberInputI18n, StringSelect, StringSelectI18n } from '@okr/shared-ui';
import { getItemLabel } from '@okr/shared-util-core';
import { UHU_LIBRARY_SECTION_MAX_LIMIT, UHU_TOPICS_CATEGORY } from '@okr/social-uhu-util';

interface UhuLibraryConfigI18n {
  uhuLibrary_title:           Signal<string>;
  uhuLibrary_subtitle:        Signal<string>;
  uhuLibrary_topics_label:    Signal<string>;
  uhuLibrary_topics_helper:   Signal<string>;
  uhuLibrary_sort_label:      Signal<string>;
  uhuLibrary_sort_helper:     Signal<string>;
  uhuLibrary_sort_newest:     Signal<string>;
  uhuLibrary_sort_best:       Signal<string>;
  uhuLibrary_max_label:       Signal<string>;
  uhuLibrary_max_placeholder: Signal<string>;
  uhuLibrary_max_helper:      Signal<string>;
}

/**
 * Configuration of a UHU help library section (spec 1.188 §14.8): the topics (none = every topic), the order
 * (newest or best rated first) and how many entries. The topics are the items of the `system` category list
 * `uhu-topics`; their labels are translation keys, resolved here.
 */
@Component({
  selector: 'okr-uhu-library-config',
  standalone: true,
  imports: [
    CheckboxGroup, StringSelect, NumberInput,
    IonCard, IonCardHeader, IonCardTitle, IonCardSubtitle, IonCardContent, IonGrid, IonRow, IonCol,
  ],
  styles: [`@media (width <= 600px) { ion-card { margin: 5px; } }`],
  template: `
    <ion-card>
      <ion-card-header>
        <ion-card-title>{{ i18n().uhuLibrary_title() }}</ion-card-title>
        <ion-card-subtitle>{{ i18n().uhuLibrary_subtitle() }}</ion-card-subtitle>
      </ion-card-header>
      <ion-card-content>
        <ion-grid>
          <ion-row>
            @if (topicKeys().length > 0) {
              <ion-col size="12">
                <okr-checkbox-group [i18n]="topicsI18n()" [stringList]="topicKeys()" [labels]="topicLabels()"
                                    [selectedStrings]="config().topicKeys" (selectedStringsChange)="patch({ topicKeys: $event })"
                                    [readOnly]="readOnly()" />
              </ion-col>
            }
            <ion-col size="12" size-md="6">
              <okr-string-select [i18n]="sortI18n()" [stringList]="sortValues" [labels]="sortLabels()"
                                 [selectedString]="config().sort" (selectedStringChange)="onSortChange($event)"
                                 [readOnly]="readOnly()" />
            </ion-col>
            <ion-col size="12" size-md="6">
              <okr-number-input [i18n]="maxI18n()" [value]="config().max" (valueChange)="patch({ max: $event })"
                                [integer]="true" [min]="1" [max]="maxLimit" [readOnly]="readOnly()" [showHelper]="true" />
            </ion-col>
          </ion-row>
        </ion-grid>
      </ion-card-content>
    </ion-card>
  `,
})
export class UhuLibraryConfiguration {
  private readonly i18nService = inject(I18nService);

  public formData = model.required<UhuLibraryConfig>();
  public readonly readOnly = input(true);
  public readonly i18n = input.required<UhuLibraryConfigI18n>();
  /** every category list of the app; the topics come from `uhu-topics` */
  public readonly categoryLists = input<CategoryListModel[]>([]);

  protected readonly sortValues = ['newest', 'best'];
  protected readonly maxLimit = UHU_LIBRARY_SECTION_MAX_LIMIT;

  /** older sections lack fields: fall back to the shape's defaults */
  protected readonly config = computed<UhuLibraryConfig>(() => {
    const c = this.formData();
    return {
      topicKeys: c?.topicKeys ?? [],
      sort: c?.sort ?? UHU_LIBRARY_CONFIG_SHAPE.sort,
      max: c?.max ?? UHU_LIBRARY_CONFIG_SHAPE.max,
    };
  });

  private readonly topicCategory = computed(() =>
    this.categoryLists().find((c) => c.name === UHU_TOPICS_CATEGORY && c.isArchived !== true));
  protected readonly topicKeys = computed(() => (this.topicCategory()?.items ?? []).map((i) => i.name));

  /** the labels are translation keys (`@social/uhu/util.uhu-topics.<item>.label`); a plain label passes through */
  private readonly topicLabelsResource = rxResource({
    params: () => ({ refs: this.topicKeys().map((k) => getItemLabel(this.topicCategory(), k)) }),
    stream: ({ params }) => params.refs.length === 0 ? of([] as string[]) : combineLatest(params.refs.map((ref) => this.i18nService.translate(ref))),
  });
  /** parallel to topicKeys; an unresolved label shows the key */
  protected readonly topicLabels = computed(() => {
    const labels = this.topicLabelsResource.value() ?? [];
    return this.topicKeys().map((k, i) => labels[i] || k);
  });

  protected readonly sortLabels = computed(() => [this.i18n().uhuLibrary_sort_newest(), this.i18n().uhuLibrary_sort_best()]);

  protected readonly topicsI18n = computed(() => ({
    name: 'topicKeys', label: this.i18n().uhuLibrary_topics_label(), helper: this.i18n().uhuLibrary_topics_helper(),
  } as CheckboxGroupI18n));
  protected readonly sortI18n = computed(() => ({
    name: 'sort', label: this.i18n().uhuLibrary_sort_label(), helper: this.i18n().uhuLibrary_sort_helper(),
  } as StringSelectI18n));
  protected readonly maxI18n = computed(() => ({
    name: 'max', label: this.i18n().uhuLibrary_max_label(),
    placeholder: this.i18n().uhuLibrary_max_placeholder(), helper: this.i18n().uhuLibrary_max_helper(),
  } as NumberInputI18n));

  protected onSortChange(value: string): void {
    if (value === 'newest' || value === 'best') this.patch({ sort: value });
  }

  protected patch(changes: Partial<UhuLibraryConfig>): void {
    this.formData.set({ ...this.config(), ...changes });
  }
}
