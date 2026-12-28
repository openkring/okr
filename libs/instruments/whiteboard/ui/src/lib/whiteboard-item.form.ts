import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonButton, IonCard, IonCardContent, IonIcon } from '@ionic/angular';

import { DESCRIPTION_LENGTH, LONG_NAME_LENGTH } from '@okr/shared-constants';
import { WhiteboardItem } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { Color, ErrorNote, TextareaInput, TextareaInputI18n, TextInput, TextInputI18n, UrlInput, UrlInputI18n } from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { coerceBoolean } from '@okr/shared-util-core';

import { WhiteboardI18n, whiteboardItemValidations } from '@okr/instruments-whiteboard-util';

/**
 * Pure editor for one canvas item (note or label): its name (the only text on the canvas), description, link and
 * colour, plus the delete button. A drawing shows only the delete button: it opens in its own editor.
 * Edits a cloned copy of a single item, never the live board array, so the live Firestore stream
 * can keep updating the board underneath without wiping this form (the grid instruments' D4 trap).
 * The parent modal drives saving and deletion.
 */
@Component({
  selector: 'okr-whiteboard-item-form',
  standalone: true,
  imports: [TextInput, TextareaInput, UrlInput, Color, ErrorNote, SvgIconPipe, IonCard, IonCardContent, IonButton, IonIcon],
  styles: [`
    @media (width <= 600px) { ion-card { margin: 5px; } }
    .actions { display: flex; align-items: center; justify-content: space-between; }
    .delete { margin-inline-start: auto; }
  `],
  template: `
    <ion-card>
      <ion-card-content class="ion-no-padding">
        @if (!isDrawing()) {
          <okr-text-input [i18n]="nameI18n()" [value]="name()" (valueChange)="onFieldChange('text', $event)" [maxLength]="nameLength" [readOnly]="isReadOnly()" />
          <okr-error-note [errors]="nameErrors()" />
          <okr-textarea-input [i18n]="descriptionI18n()" [value]="description()" (valueChange)="onFieldChange('description', $event)" [maxLength]="descriptionLength" [readOnly]="isReadOnly()" [errors]="descriptionErrors()" />
          <okr-url [i18n]="urlI18n()" [value]="url()" (valueChange)="onFieldChange('url', $event)" [openable]="true" [readOnly]="isReadOnly()" />
          <okr-error-note [errors]="urlErrors()" />
        }
        <div class="actions">
          @if (!isDrawing()) {
            <div>
              <okr-color [compact]="true" [label]="i18n().itemColor_label()" [hexColor]="colorHex()" (hexColorChange)="onFieldChange('color', $event)" [readOnly]="isReadOnly()" />
              <okr-error-note [errors]="colorErrors()" />
            </div>
          }
          @if (!isReadOnly()) {
            <ion-button class="delete" color="danger" fill="clear" (click)="deleteClicked.emit()">
              <ion-icon slot="start" src="{{ 'trash' | svgIcon }}" />
              {{ i18n().as_delete() }}
            </ion-button>
          }
        </div>
      </ion-card-content>
    </ion-card>
  `,
})
export class WhiteboardItemForm {
  public readonly i18n = input.required<WhiteboardI18n>();
  public item = model.required<WhiteboardItem>();
  public readonly readOnly = input(false);

  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();
  public readonly deleteClicked = output<void>();

  /** kept in step with the caps the Vest suite enforces on these fields */
  protected readonly nameLength = LONG_NAME_LENGTH;
  protected readonly descriptionLength = DESCRIPTION_LENGTH;

  protected readonly itemForm = form(this.item, (path) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    validateVestTree(path, whiteboardItemValidations as any));

  // per-field errors for the notes under each field
  private readonly validationResult = vestErrors(this.itemForm);
  protected readonly nameErrors = computed(() => this.validationResult().getErrors('text'));
  protected readonly descriptionErrors = computed(() => this.validationResult().getErrors('description'));
  protected readonly urlErrors = computed(() => this.validationResult().getErrors('url'));
  protected readonly colorErrors = computed(() => this.validationResult().getErrors('color'));

  constructor() {
    effect(() => this.valid.emit(this.itemForm().valid()));
  }

  /** '' means "theme default"; the Color picker needs a concrete hex to display. */
  private static readonly DEFAULT_NOTE_HEX = '#fff4b8';
  private static readonly DEFAULT_LABEL_HEX = '#000000';

  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  protected readonly isDrawing = computed(() => this.item().kind === 'drawing');
  protected readonly name = computed(() => this.item().text ?? '');
  protected readonly description = computed(() => this.item().description ?? '');
  protected readonly url = computed(() => this.item().url ?? '');
  protected readonly colorHex = computed(() => this.item().color
    || (this.item().kind === 'label' ? WhiteboardItemForm.DEFAULT_LABEL_HEX : WhiteboardItemForm.DEFAULT_NOTE_HEX));

  protected readonly nameI18n = computed(() => ({
    name: 'text',
    label: this.i18n().itemName_label(),
    placeholder: this.i18n().itemName_placeholder(),
  } as TextInputI18n));

  protected readonly descriptionI18n = computed(() => ({
    name: 'description',
    label: this.i18n().description_label(),
    placeholder: this.i18n().description_placeholder(),
  } as TextareaInputI18n));

  protected readonly urlI18n = computed(() => ({
    name: 'url',
    label: this.i18n().itemUrl_label(),
    placeholder: this.i18n().itemUrl_placeholder(),
    open: this.i18n().itemUrl_open(),
  } as UrlInputI18n));

  protected onFieldChange(field: 'text' | 'description' | 'url' | 'color', value: string): void {
    this.dirty.emit(true);
    this.item.update((it) => ({ ...it, [field]: value }));
  }
}
