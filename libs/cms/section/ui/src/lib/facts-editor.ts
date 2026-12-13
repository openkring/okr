import { Component, computed, input, model } from '@angular/core';
import { IonButton, IonCol, IonGrid, IonIcon, IonNote, IonRow } from '@ionic/angular';

import { SECTION_FACTS_MAX, SectionFact } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { Checkbox, CheckboxI18n, ErrorNote, TextareaInput, TextareaInputI18n, TextInput, TextInputI18n } from '@okr/shared-ui';
import { addFact, FACT_LABEL_LENGTH, FACT_VALUE_LENGTH, getFieldErrors, moveFact, removeFact, SectionErrors, SectionI18n, updateFact } from '@okr/cms-section-util';

/**
 * The list of facts of a hero side panel or a tile card (spec 1.214 §5.2): one row per fact with its name, its
 * content and the «grosse Zahl» switch (each on a line of its own), below them on their own line buttons to move it up or down and to remove it, and a button to add one.
 * Dumb: the parent owns the list and shows its own errors; the rows' errors come in as `facts[i].label` /
 * `facts[i].value` keys. The name and content are capped by FACT_LABEL_LENGTH / FACT_VALUE_LENGTH (factsValidations).
 */
@Component({
  selector: 'okr-facts-editor',
  standalone: true,
  imports: [TextInput, TextareaInput, Checkbox, ErrorNote, SvgIconPipe, IonGrid, IonRow, IonCol, IonButton, IonIcon, IonNote],
  styles: [`
    .fact { border-bottom: 1px solid var(--ion-color-light-shade); padding-bottom: 4px; }
    /* the buttons act on the whole entry, so they get a line of their own below its fields */
    .fact-actions { display: flex; justify-content: flex-end; align-items: center; padding-top: 0; padding-bottom: 0; }
  `],
  template: `
    <ion-grid>
      @if (facts().length === 0) {
        <ion-row><ion-col size="12"><ion-note>{{ i18n().facts_empty() }}</ion-note></ion-col></ion-row>
      }
      @for (fact of facts(); track $index; let i = $index) {
        <ion-row class="fact">
          <ion-col size="12">
            <okr-text-input [i18n]="labelI18n()" [value]="fact.label" (valueChange)="onChange(i, { label: $event })"
                            [maxLength]="labelLength" [readOnly]="isReadOnly()" />
            <okr-error-note [errors]="errorsFor('facts[' + i + '].label')" />
          </ion-col>
          <ion-col size="12">
            <okr-textarea-input [i18n]="valueI18n()" [value]="fact.value" (valueChange)="onChange(i, { value: $event })"
                                [rows]="1" [maxLength]="valueLength" [showHelper]="true" [readOnly]="isReadOnly()"
                                [errors]="errorsFor('facts[' + i + '].value')" />
          </ion-col>
          <ion-col size="12">
            <okr-checkbox [i18n]="emphasisI18n()" [checked]="!!fact.emphasis" (checkedChange)="onChange(i, { emphasis: $event })"
                          [showHelper]="true" [readOnly]="isReadOnly()" />
          </ion-col>
          @if (!isReadOnly()) {
            <ion-col size="12" class="fact-actions">
              <ion-button fill="clear" color="medium" [disabled]="i === 0" [attr.aria-label]="i18n().facts_moveUp()" (click)="onMove(i, -1)">
                <ion-icon slot="icon-only" src="{{ 'arrow-up' | svgIcon }}" />
              </ion-button>
              <ion-button fill="clear" color="medium" [disabled]="i === facts().length - 1" [attr.aria-label]="i18n().facts_moveDown()" (click)="onMove(i, 1)">
                <ion-icon slot="icon-only" src="{{ 'arrow-down' | svgIcon }}" />
              </ion-button>
              <ion-button fill="clear" color="medium" [attr.aria-label]="i18n().facts_remove()" (click)="onRemove(i)">
                <ion-icon slot="icon-only" src="{{ 'cancel-circle' | svgIcon }}" />
              </ion-button>
            </ion-col>
          }
        </ion-row>
      }
      <ion-row>
        <ion-col size="12">
          <okr-error-note [errors]="errorsFor('facts')" />
          @if (!isReadOnly()) {
            @if (isFull()) {
              <ion-note>{{ i18n().facts_full() }}</ion-note>
            } @else {
              <ion-button fill="clear" (click)="onAdd()">
                <ion-icon slot="start" src="{{ 'add-circle' | svgIcon }}" />
                {{ i18n().facts_add() }}
              </ion-button>
            }
          }
        </ion-col>
      </ion-row>
    </ion-grid>
  `,
})
export class FactsEditor {
  // inputs
  public readonly facts = model<SectionFact[]>([]);
  public readonly readOnly = input(false);
  public readonly i18n = input.required<SectionI18n>();
  /** vest field name -> messages; this editor reads `facts` and `facts[i].label` / `facts[i].value` */
  public readonly errors = input<SectionErrors>({});

  protected readonly isReadOnly = computed(() => this.readOnly() === true);
  protected readonly isFull = computed(() => this.facts().length >= SECTION_FACTS_MAX);
  // bound to the caps factsValidations enforces
  protected readonly labelLength = FACT_LABEL_LENGTH;
  protected readonly valueLength = FACT_VALUE_LENGTH;

  protected readonly labelI18n = computed((): TextInputI18n => ({
    name: 'factLabel', label: this.i18n().facts_label_label(), placeholder: this.i18n().facts_label_placeholder(), helper: '',
  }));
  protected readonly valueI18n = computed((): TextareaInputI18n => ({
    name: 'factValue', label: this.i18n().facts_value_label(), placeholder: this.i18n().facts_value_placeholder(), helper: this.i18n().facts_value_helper(),
  }));
  protected readonly emphasisI18n = computed((): CheckboxI18n => ({
    name: 'factEmphasis', label: this.i18n().facts_emphasis_label(), helper: this.i18n().facts_emphasis_helper(),
  }));

  protected errorsFor(field: string): string[] {
    return getFieldErrors(this.errors(), field);
  }

  protected onAdd(): void {
    if (!this.isReadOnly()) this.facts.update((facts) => addFact(facts));
  }

  protected onRemove(index: number): void {
    if (!this.isReadOnly()) this.facts.update((facts) => removeFact(facts, index));
  }

  protected onMove(index: number, delta: -1 | 1): void {
    if (!this.isReadOnly()) this.facts.update((facts) => moveFact(facts, index, delta));
  }

  protected onChange(index: number, patch: Partial<SectionFact>): void {
    if (!this.isReadOnly()) this.facts.update((facts) => updateFact(facts, index, patch));
  }
}
