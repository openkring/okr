import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonCol, IonGrid, IonRow } from '@ionic/angular';

import {
  CARD_DECKS, CardDeck, MULTIPLIER_MODES, MultiplierMode, SchieberI18n, SchieberSettings, isCardDeck, isMultiplierMode,
  schieberSettingsValidations, withMultipliers,
} from '@okr/games-schieber-util';
import { Checkbox, CheckboxI18n, ErrorNote, NumberInput, NumberInputI18n, StringSelect, StringSelectI18n } from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';

/** Schieber settings: card deck, how the trumps count, the target and whether Weis and Stöck count. */
@Component({
  selector: 'okr-schieber-settings-form',
  standalone: true,
  imports: [IonCard, IonCardContent, IonGrid, IonRow, IonCol, StringSelect, NumberInput, Checkbox, ErrorNote],
  styles: [`@media (width <= 600px) { ion-card { margin: 5px; } }`],
  template: `
    @if (showForm()) {
      <form novalidate>
        <ion-card>
          <ion-card-content class="ion-no-padding">
            <ion-grid>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-string-select [i18n]="deckI18n()" [stringList]="decks" [labels]="deckLabels()"
                    [selectedString]="formData().deck" (selectedStringChange)="setDeck($event)" [readOnly]="false" />
                  <okr-error-note [errors]="deckErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-string-select [i18n]="multipliersI18n()" [stringList]="modes" [labels]="modeLabels()"
                    [selectedString]="formData().multipliers" (selectedStringChange)="setMultipliers($event)" [readOnly]="false" />
                  <okr-error-note [errors]="multipliersErrors()" />
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-number-input [i18n]="targetI18n()" [value]="formData().target" (valueChange)="setTarget($event)"
                    [integer]="true" [readOnly]="false" />
                  <okr-error-note [errors]="targetErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-checkbox [i18n]="weisI18n()" [checked]="formData().weis" (checkedChange)="setWeis($event)"
                    [toggle]="true" [readOnly]="false" />
                </ion-col>
              </ion-row>
            </ion-grid>
          </ion-card-content>
        </ion-card>
      </form>
    }
  `,
})
export class SchieberSettingsForm {
  public readonly i18n = input.required<SchieberI18n>();
  public readonly formData = model.required<SchieberSettings>();
  public readonly showForm = input(true);
  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();

  protected readonly decks: string[] = [...CARD_DECKS];
  protected readonly modes: string[] = [...MULTIPLIER_MODES];

  protected readonly settingsForm = form(this.formData, path => validateVestTree(path, schieberSettingsValidations as never));
  private readonly result = vestErrors(this.settingsForm);
  protected readonly deckErrors = computed(() => this.result().getErrors('deck'));
  protected readonly multipliersErrors = computed(() => this.result().getErrors('multipliers'));
  protected readonly targetErrors = computed(() => this.result().getErrors('target'));

  constructor() {
    effect(() => this.valid.emit(this.settingsForm().valid()));
  }

  protected readonly deckLabels = computed(() => [this.i18n().deck_de(), this.i18n().deck_fr()]);
  protected readonly modeLabels = computed(() => [this.i18n().mult_classic(), this.i18n().mult_single()]);
  protected readonly deckI18n = computed((): StringSelectI18n => ({ name: 'deck', label: this.i18n().settings_cards() }));
  protected readonly multipliersI18n = computed((): StringSelectI18n => ({ name: 'multipliers', label: this.i18n().settings_multipliers() }));
  protected readonly targetI18n = computed((): NumberInputI18n => ({
    name: 'target', label: this.i18n().settings_target(), placeholder: '2500', helper: this.i18n().settings_target_helper(),
  }));
  protected readonly weisI18n = computed((): CheckboxI18n => ({ name: 'weis', label: this.i18n().settings_weis(), helper: '' }));

  protected setDeck(value: string): void {
    if (isCardDeck(value)) this.update({ deck: value as CardDeck });
  }
  /** a target still at the old mode's default follows the mode (1000 for ×1, 2500 otherwise) */
  protected setMultipliers(value: string): void {
    if (isMultiplierMode(value) && value !== this.formData().multipliers) {
      this.dirty.emit(true);
      this.formData.update(s => ({ ...s, ...withMultipliers(s, value as MultiplierMode) }));
    }
  }
  protected setTarget(value: number): void { this.update({ target: value }); }
  protected setWeis(value: boolean): void { this.update({ weis: value }); }

  private update(patch: Partial<SchieberSettings>): void {
    this.dirty.emit(true);
    this.formData.update(s => ({ ...s, ...patch }));
  }
}
