import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonButton, IonCard, IonCardContent, IonIcon } from '@ionic/angular';

import { DESCRIPTION_LENGTH, LONG_NAME_LENGTH, URL_LENGTH } from '@okr/shared-constants';
import { MindmapNode } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { Checkbox, CheckboxI18n, Color, ErrorNote, TextareaInput, TextareaInputI18n, TextInput, TextInputI18n, UrlInput, UrlInputI18n } from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { coerceBoolean } from '@okr/shared-util-core';

import { DEFAULT_NODE_COLOR, MindmapI18n, mindmapNodeValidations } from '@okr/instruments-mindmap-util';

/**
 * One topic of a mindmap: name, link, colour and note, plus the delete button (not for the central topic). Edits a copy;
 * the parent modal saves and deletes.
 */
@Component({
  selector: 'okr-mindmap-node-form',
  standalone: true,
  imports: [TextInput, TextareaInput, UrlInput, Color, Checkbox, ErrorNote, SvgIconPipe, IonCard, IonCardContent, IonButton, IonIcon],
  styles: [`
    @media (width <= 600px) { ion-card { margin: 5px; } }
    .actions { display: flex; justify-content: flex-end; }
  `],
  template: `
    <ion-card>
      <ion-card-content class="ion-no-padding">
        <okr-text-input [i18n]="nameI18n()" [value]="node().name" (valueChange)="onFieldChange('name', $event)" [maxLength]="nameLength" [readOnly]="isReadOnly()" />
        <okr-error-note [errors]="nameErrors()" />
        <okr-url [i18n]="urlI18n()" [value]="node().url" (valueChange)="onFieldChange('url', $event)" [maxLength]="urlLength" [openable]="true" [readOnly]="isReadOnly()" />
        <okr-error-note [errors]="urlErrors()" />
        @if (!isReadOnly()) {
          <okr-checkbox [i18n]="coloredI18n()" [readOnly]="false" [checked]="isColored()" [toggle]="true" (checkedChange)="onColoredChange($event)" />
          @if (isColored()) {
            <okr-color [compact]="true" [readOnly]="false" [label]="i18n().nodeColor_label()" [hexColor]="node().color" (hexColorChange)="onFieldChange('color', $event)" />
          }
          <okr-error-note [errors]="colorErrors()" />
        }
        <okr-textarea-input [i18n]="noteI18n()" [value]="node().note" (valueChange)="onFieldChange('note', $event)" [maxLength]="noteLength" [readOnly]="isReadOnly()" [errors]="noteErrors()" />
        @if (canDelete()) {
          <div class="actions">
            <ion-button color="danger" fill="clear" (click)="deleteClicked.emit()">
              <ion-icon slot="start" src="{{ 'trash' | svgIcon }}" />
              {{ i18n().as_delete() }}
            </ion-button>
          </div>
        }
      </ion-card-content>
    </ion-card>
  `,
})
export class MindmapNodeForm {
  public readonly i18n = input.required<MindmapI18n>();
  public node = model.required<MindmapNode>();
  public readonly readOnly = input(false);

  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();
  public readonly deleteClicked = output<void>();

  /** kept in step with the caps the Vest suite enforces on these fields */
  protected readonly nameLength = LONG_NAME_LENGTH;
  protected readonly noteLength = DESCRIPTION_LENGTH;
  protected readonly urlLength = URL_LENGTH;

  protected readonly nodeForm = form(this.node, (path) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    validateVestTree(path, mindmapNodeValidations as any));

  // per-field errors for the notes under each field
  private readonly validationResult = vestErrors(this.nodeForm);
  protected readonly nameErrors = computed(() => this.validationResult().getErrors('name'));
  protected readonly urlErrors = computed(() => this.validationResult().getErrors('url'));
  protected readonly colorErrors = computed(() => this.validationResult().getErrors('color'));
  protected readonly noteErrors = computed(() => this.validationResult().getErrors('note'));

  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  protected readonly isColored = computed(() => this.node().color !== '');
  protected readonly canDelete = computed(() => !this.isReadOnly() && this.node().parentKey !== '');

  protected readonly nameI18n = computed(() => ({
    name: 'name',
    label: this.i18n().nodeName_label(),
    placeholder: this.i18n().nodeName_placeholder(),
  } as TextInputI18n));

  protected readonly urlI18n = computed(() => ({
    name: 'url',
    label: this.i18n().nodeUrl_label(),
    placeholder: this.i18n().nodeUrl_placeholder(),
    open: this.i18n().nodeUrl_open(),
  } as UrlInputI18n));

  protected readonly coloredI18n = computed(() => ({
    name: 'colored',
    label: this.i18n().nodeColored_label(),
    helper: '',
  } as CheckboxI18n));

  protected readonly noteI18n = computed(() => ({
    name: 'note',
    label: this.i18n().nodeNote_label(),
    placeholder: this.i18n().nodeNote_placeholder(),
  } as TextareaInputI18n));

  constructor() {
    effect(() => this.valid.emit(this.nodeForm().valid()));
  }

  protected onColoredChange(isColored: boolean): void {
    if (isColored === this.isColored()) return;
    this.onFieldChange('color', isColored ? DEFAULT_NODE_COLOR : '');
  }

  protected onFieldChange(field: 'name' | 'url' | 'color' | 'note', value: string): void {
    if (value === this.node()[field]) return;
    this.dirty.emit(true);
    this.node.update((node) => ({ ...node, [field]: value }));
  }
}
