import { AsyncPipe } from '@angular/common';
import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonCol, IonGrid, IonNote, IonRow } from '@ionic/angular';

import { TranslatePipe } from '@okr/shared-i18n';
import { CategoryListModel, ListingDirection, MarketplaceBoardModel } from '@okr/shared-models';
import { Checkbox, CheckboxI18n, ErrorNote } from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { getItemLabel } from '@okr/shared-util-core';
import { MarketplaceI18n, SubscriptionFormModel, subscriptionValidations } from '@okr/social-marketplace-util';

const DIRECTIONS: ListingDirection[] = ['offer', 'request'];

/** «Neue Inserate melden» on one board (spec 1.183 phase B). No save button: the parent's change-confirmation drives saving. */
@Component({
  selector: 'okr-subscription-form',
  standalone: true,
  imports: [Checkbox, ErrorNote, TranslatePipe, AsyncPipe, IonGrid, IonRow, IonCol, IonCard, IonCardContent, IonNote],
  styles: [`
    @media (width <= 600px) { ion-card { margin: 5px; } }
    .group-label { display: block; padding: 8px 16px 0; }
  `],
  template: `
    @if (showForm()) {
      <form novalidate>
        <ion-card>
          <ion-card-content class="ion-no-padding">
            <ion-grid>
              <ion-row>
                <ion-col size="12">
                  <okr-checkbox [i18n]="activeI18n()" [checked]="active()" (checkedChange)="onFieldChange('active', $event)" [readOnly]="false" />
                </ion-col>
              </ion-row>
              @if (active()) {
                @if (boardDirections().length > 1) {
                  <ion-row>
                    <ion-col size="12">
                      <ion-note class="group-label">{{ i18n().subscription_what }}</ion-note>
                      @for (direction of boardDirections(); track direction) {
                        <okr-checkbox [i18n]="directionI18n(direction)" [checked]="directions().includes(direction)"
                          (checkedChange)="onToggle('directions', direction, $event)" [readOnly]="false" />
                      }
                      <okr-error-note [errors]="directionsErrors()" />
                    </ion-col>
                  </ion-row>
                }
                @if (categories().length > 0) {
                  <ion-row>
                    <ion-col size="12">
                      <ion-note class="group-label">{{ i18n().subscription_categories }} · {{ i18n().subscription_categories_hint }}</ion-note>
                      @for (item of categories(); track item.name) {
                        <okr-checkbox [i18n]="{ name: item.name, label: (categoryLabel(item.name) | translate | async) ?? item.name, helper: '' }"
                          [checked]="categoryKeys().includes(item.name)" (checkedChange)="onToggle('categoryKeys', item.name, $event)" [readOnly]="false" />
                      }
                    </ion-col>
                  </ion-row>
                }
              }
            </ion-grid>
          </ion-card-content>
        </ion-card>
      </form>
    }
  `,
})
export class SubscriptionForm {
  // inputs
  public formData = model.required<SubscriptionFormModel>();
  public readonly board = input.required<MarketplaceBoardModel>();
  public readonly categoryList = input<CategoryListModel | undefined>();
  public readonly i18n = input.required<MarketplaceI18n>();
  public readonly showForm = input(true);

  // outputs
  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();

  protected readonly subscriptionForm = form(this.formData, (path) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    validateVestTree(path, subscriptionValidations as any),
  );
  private readonly validationResult = vestErrors(this.subscriptionForm);
  protected readonly directionsErrors = computed(() => this.validationResult().getErrors('directions'));

  constructor() {
    effect(() => this.valid.emit(this.subscriptionForm().valid()));
  }

  // field accessors
  protected readonly active = computed(() => this.formData()?.active === true);
  protected readonly directions = computed(() => this.formData()?.directions ?? []);
  protected readonly categoryKeys = computed(() => this.formData()?.categoryKeys ?? []);
  protected readonly boardDirections = computed(() => DIRECTIONS.filter((d) => (this.board().directions ?? ['offer']).includes(d)));
  protected readonly categories = computed(() => this.categoryList()?.items ?? []);

  protected readonly activeI18n = computed(() => ({ name: 'active', label: this.i18n().subscription_active, helper: '' }) as CheckboxI18n);

  protected directionI18n(direction: ListingDirection): CheckboxI18n {
    const label = direction === 'offer' ? this.i18n().page_direction_offer : this.i18n().page_direction_request;
    return { name: direction, label, helper: '' };
  }

  protected categoryLabel(itemName: string): string {
    return getItemLabel(this.categoryList(), itemName);
  }

  protected onFieldChange(fieldName: keyof SubscriptionFormModel, fieldValue: unknown): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, [fieldName]: fieldValue }));
  }

  /** adds or removes one value of an array field, keeping the canonical order */
  protected onToggle(fieldName: 'directions' | 'categoryKeys', value: string, on: boolean): void {
    const all: string[] = fieldName === 'directions' ? DIRECTIONS : this.categories().map((c) => c.name);
    const current = (this.formData()?.[fieldName] ?? []) as string[];
    this.onFieldChange(fieldName, all.filter((v) => (v === value ? on : current.includes(v))));
  }
}
