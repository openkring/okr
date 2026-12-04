import { Component, input, linkedSignal, model, output, Signal } from '@angular/core';
import { IonButton, IonCard, IonCardContent, IonCardHeader, IonCardSubtitle, IonCardTitle, IonCol, IonGrid, IonIcon, IonNote, IonRow } from '@ionic/angular';

import { ListConfig } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { Checkbox, CheckboxI18n } from '@okr/shared-ui';

interface ListConfigI18n {
  list_config_title:                Signal<string>;
  list_config_subtitle:             Signal<string>;
  list_config_group_label:          Signal<string>;
  list_config_group_select:         Signal<string>;
  list_config_group_all:            Signal<string>;
  list_config_group_helper:         Signal<string>;
  list_config_group_clear:          Signal<string>;
  list_config_showCompleted_label:  Signal<string>;
  list_config_showCompleted_helper: Signal<string>;
  list_config_allowClear_label:     Signal<string>;
  list_config_allowClear_helper:    Signal<string>;
}

/**
 * Configuration of a list section (spec 1.195): the group whose members share the list (empty = every
 * signed-in member of the tenant), whether ticked entries stay visible and whether members may clear them.
 * The group is a selector: its key is never typed and carries no length cap. Picking is the parent's job
 * (`groupSelectClicked`), so this component stays presentational.
 */
@Component({
  selector: 'okr-list-config',
  standalone: true,
  imports: [
    Checkbox, SvgIconPipe,
    IonCard, IonCardHeader, IonCardTitle, IonCardSubtitle, IonCardContent, IonGrid, IonRow, IonCol, IonButton, IonIcon, IonNote
  ],
  styles: [`@media (width <= 600px) { ion-card { margin: 5px; } }`],
  template: `
    <ion-card>
      <ion-card-header>
        <ion-card-title>{{ i18n().list_config_title() }}</ion-card-title>
        <ion-card-subtitle>{{ i18n().list_config_subtitle() }}</ion-card-subtitle>
      </ion-card-header>
      <ion-card-content>
        <ion-grid>
          <ion-row>
            <ion-col size="12">
              <ion-button fill="outline" [disabled]="readOnly()" (click)="groupSelectClicked.emit()">
                <ion-icon slot="start" src="{{ 'search' | svgIcon }}" />
                {{ groupLabel() }}
              </ion-button>
              @if (groupKey() && !readOnly()) {
                <ion-button fill="clear" (click)="onFieldChange('groupKey', '')">
                  <ion-icon slot="start" src="{{ 'close' | svgIcon }}" />
                  {{ i18n().list_config_group_clear() }}
                </ion-button>
              }
              <ion-note style="display: block">{{ i18n().list_config_group_helper() }}</ion-note>
            </ion-col>
          </ion-row>
          <ion-row>
            <ion-col size="12" size-md="6">
              <okr-checkbox [i18n]="showCompletedI18n()" [checked]="showCompleted()" (checkedChange)="onFieldChange('showCompleted', $event)"
                            [showHelper]="true" [readOnly]="readOnly()" />
            </ion-col>
            <ion-col size="12" size-md="6">
              <okr-checkbox [i18n]="allowClearI18n()" [checked]="allowClear()" (checkedChange)="onFieldChange('allowClear', $event)"
                            [showHelper]="true" [readOnly]="readOnly()" />
            </ion-col>
          </ion-row>
        </ion-grid>
      </ion-card-content>
    </ion-card>
  `
})
export class ListConfiguration {
  public formData = model.required<ListConfig>();
  public readonly readOnly = input(true);
  public readonly i18n = input.required<ListConfigI18n>();
  /** the chosen group's name; '' while unknown (the button then shows the key) */
  public readonly groupName = input('');

  /** the parent opens the group picker */
  public readonly groupSelectClicked = output<void>();

  protected groupKey = linkedSignal(() => this.formData().groupKey ?? '');
  protected showCompleted = linkedSignal(() => this.formData().showCompleted ?? true);
  protected allowClear = linkedSignal(() => this.formData().allowClear ?? true);

  /** «Alle Mitglieder» for an empty key, else the group's name (its key until the name is known) */
  protected groupLabel(): string {
    const key = this.groupKey();
    if (!key) return this.i18n().list_config_group_all();
    return this.groupName() || key;
  }

  protected showCompletedI18n(): CheckboxI18n {
    return { name: 'showCompleted', label: this.i18n().list_config_showCompleted_label(), helper: this.i18n().list_config_showCompleted_helper() } as CheckboxI18n;
  }

  protected allowClearI18n(): CheckboxI18n {
    return { name: 'allowClear', label: this.i18n().list_config_allowClear_label(), helper: this.i18n().list_config_allowClear_helper() } as CheckboxI18n;
  }

  protected onFieldChange(field: keyof ListConfig, value: unknown): void {
    this.formData.update((vm) => ({ ...vm, [field]: value }));
  }
}
