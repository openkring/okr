import { Component, computed, inject, input, model, output, viewChild } from '@angular/core';
import { AlertController, IonButton, IonCard, IonCardContent, IonCardHeader, IonCardTitle, IonIcon, IonInput, IonItem, IonLabel, IonList, IonNote, IonReorder, IonReorderGroup, ItemReorderEventDetail, ToastController } from '@ionic/angular';

import { MaskitoDirective } from '@maskito/angular';
import { MaskitoElementPredicate, MaskitoOptions } from '@maskito/core';

import { LowercaseWordMask } from '@okr/shared-config';
import { NAME_LENGTH } from '@okr/shared-constants';
import { I18nService } from '@okr/shared-i18n';
import { SvgIconPipe } from '@okr/shared-pipes';
import { okrPrompt, copyToClipboardWithConfirmation, QuickEntryService, QuickEntryToken, QuickEntryResolver } from '@okr/shared-util-angular';
import { coerceBoolean } from '@okr/shared-util-core';

import { PFX } from './scope';

/**
 * Optional rich label for an entry of a StringList: title/subtitle on the left,
 * meta lines (e.g. type and key) right-aligned on the right.
 */
export interface StringListLabel {
  title: string;
  subTitle?: string;
  meta?: string[];
}

/**
 * Vest updates work by binding to ngModel.
 * In this component, we can not use ngModel to bind the strings to the model, because the strings are stored as an array.
 * That is why we notify the parent component about the changes.
 */

@Component({
  selector: 'okr-strings',
  standalone: true,
  imports: [
    SvgIconPipe,
    MaskitoDirective,
    IonList, IonItem,
    IonLabel, IonInput, IonIcon, IonNote,
    IonReorderGroup, IonReorder,
    IonCard, IonCardHeader, IonCardContent, IonCardTitle, IonButton
  ],
  styles: [`
    @media (width <= 600px) { ion-card { margin: 5px;} }
    .title { font-size: 1.25rem; font-weight: 500; margin-left: 0;}
    ion-card-header { padding: 0; }
    .string-meta { display: flex; flex-direction: column; align-items: flex-end; text-align: right; font-size: 0.75rem; }
  `],
  template: `
    <ion-card>
      <ion-card-header>
        <ion-card-title>
          <ion-item lines="none" no-padding>
            <div class="title">{{ cardTitle() }}</div>
            @if(!isReadOnly() && inputStyle() === 'select') {
                <ion-button slot="end" fill="clear" (click)="selectClicked.emit()" size="default">
                  <ion-icon color="secondary" slot="icon-only" src="{{'add-circle' | svgIcon }}" />
                </ion-button>
            }
          </ion-item>
        </ion-card-title>
      </ion-card-header>
      <ion-card-content class="ion-no-padding">
        @if((description() ?? '').length > 0) {
          <ion-item lines="none">
            <ion-label>{{ description() }}</ion-label>
          </ion-item>
        }
        @if(isReadOnly()) {
            <ion-list>
              @for(text of strings(); track $index) {
                <ion-item>
                  @if (labelOf(text); as label) {
                    <ion-label>
                      <h3>{{ label.title }}</h3>
                      @if (label.subTitle) {
                        <p>{{ label.subTitle }}</p>
                      }
                    </ion-label>
                    @if (label.meta?.length) {
                      <ion-note slot="end" class="string-meta">
                        @for (line of label.meta; track $index) {
                          <span>{{ line }}</span>
                        }
                      </ion-note>
                    }
                  } @else {
                    <ion-label>{{ text }}</ion-label>
                  }
                  @if (isCopyable()) {
                    <ion-icon slot="end" src="{{'copy' | svgIcon }}" (click)="copy(text)" />
                  }
                </ion-item>
              }
            </ion-list>
        } @else {
            <!-- we deliberately use ion-input here, because we do not want to interfere with the vest from update of strings() -->
            @if(inputStyle() === 'text') {
              <ion-item lines="none">
                <ion-input [value]="''" (ionChange)="save($event)" (keyup.enter)="onEnter()" (ionInput)="onQuickEntryInput($event)" #stringInput
                  [label]="addLabel()"
                  labelPlacement="floating"
                  inputMode="text"
                  type="text"
                  [counter]="true"
                  [maxlength]="maxLength()"
                  [placeholder]="placeholder()"
                  [maskito]="mask()"
                  [maskitoElement]="maskPredicate"
                />
              </ion-item>
            } 

          @if(strings(); as strings) {
            <ion-list>
              <!-- Casting $event to $any is a temporary fix for this bug https://github.com/ionic-team/ionic-framework/issues/24245 -->
              <ion-reorder-group  [disabled]=false (ionItemReorder)="reorder($any($event))">
                @for(text of strings; track $index) {
                  <ion-item>
                    <ion-reorder slot="start" />
                    @if (labelOf(text); as label) {
                      <ion-label>
                        <h3>{{ label.title }}</h3>
                        @if (label.subTitle) {
                          <p>{{ label.subTitle }}</p>
                        }
                      </ion-label>
                      @if (label.meta?.length) {
                        <ion-note slot="end" class="string-meta">
                          @for (line of label.meta; track $index) {
                            <span>{{ line }}</span>
                          }
                        </ion-note>
                      }
                    } @else {
                      <ion-label>{{ text }}</ion-label>
                    }
                    <ion-icon src="{{'cancel' | svgIcon }}" (click)="remove($index)" slot="end" />
                    @if (isCopyable()) {
                      <ion-icon slot="end" src="{{'copy' | svgIcon }}" (click)="copy(text)" />
                    }
                    @if (isEditable()) {
                      <ion-icon slot="end" src="{{'edit' | svgIcon }}" (click)="edit(text, $index)" />
                    }
                  </ion-item>
                }
              </ion-reorder-group>
            </ion-list>
          }
        }
      </ion-card-content>
    </ion-card>
  `
})
export class StringList {
  private readonly toastController = inject(ToastController);
  private readonly alertController = inject(AlertController);
  private i18nService = inject(I18nService);
  private readonly quickEntryService = inject(QuickEntryService);

  // inputs
  public strings = model.required<string[]>(); // the keys of the menu items
  public title = input<string>();
  public add = input<string>();
  public copyable = input(false);
  public editable = input(false);
  public inputStyle = input<'text' | 'select'>('text');
  public readOnly = input.required<boolean>();
  public description = input<string>();
  public mask = input<MaskitoOptions>(LowercaseWordMask);
  public maxLength = input(NAME_LENGTH);
  public selectLabel = input<string>();
  /** placeholder of the add-input, e.g. an example email address */
  public placeholder = input('ssssss');
  /** Set to false to keep the entry as typed (default: entries are lowercased). */
  public lowercase = input(true);
  /**
   * Opt-in quick entry: when set, typing '//', '!!' or '@' in the add-input calls this
   * resolver and replaces the token with the text it returns. Left undefined, quick
   * entry is off. The resolver lives in the parent, because the pickers it needs sit in
   * feature libs that this ui lib must not depend on.
   */
  public quickEntryResolver = input<QuickEntryResolver>();
  /**
   * Optional rich labels, looked up by entry. An entry without a label falls back to its plain text.
   * Used e.g. by the page form to show a section's title/subtitle and type/key instead of its bare key.
   */
  public labels = input<Record<string, StringListLabel>>({});

  // coerced boolean inputs
  protected isCopyable = computed(() => coerceBoolean(this.copyable()));
  protected isEditable = computed(() => coerceBoolean(this.editable()));
  protected isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  protected isLowercase = computed(() => coerceBoolean(this.lowercase()));

  /** Guards against the programmatic value write re-entering onQuickEntryInput. */
  private isSettingQuickEntryValue = false;

  // output signals
  public selectClicked = output<void>();

  // view children
  public stringInput = viewChild<IonInput>('stringInput');

  // i18n
  protected readonly i18n = this.i18nService.translateAll({
    string_title: PFX + 'string.title',
    string_edit: PFX + 'string.edit',
    string_add: PFX + 'string.add',
    ok: '@ok',
    cancel: '@cancel'
  });

  // computed
  protected cardTitle = computed(() => this.title() || this.i18n.string_title());
  protected addLabel = computed(() => this.add() || this.i18n.string_add());

  protected labelOf(text: string): StringListLabel | undefined {
    return this.labels()[text];
  }

  public save($event: CustomEvent): void {
    // Opening a quick-entry picker ('//', '!!', '@') blurs the input, which fires ionChange
    // with the still-bare token. Skip it so the raw token is not committed as an entry;
    // the resolved value is committed on Enter (onEnter) once the picker returns.
    if (this.isSettingQuickEntryValue) return;
    this.addString($event?.detail?.value ?? '');
  }

  /**
   * Add the current input value on Enter. Needed because a quick-entry ('//', '!!', '@')
   * sets the value programmatically, so `ionChange` does not fire on the following Enter
   * and the entry would never be added.
   */
  protected onEnter(): void {
    this.addString(this.stringInput()?.value ?? '');
  }

  private addString(rawValue: string | number): void {
    const trimmed = String(rawValue ?? '').trim();
    const newString = this.isLowercase() ? trimmed.toLowerCase() : trimmed;
    this.resetInput();
    if (newString.length === 0) return;  // prevent adding empty strings
    this.strings.update(arr => {
      if (arr.some(s => s.toLowerCase() === newString.toLowerCase())) return arr; // Prevent duplicates (case-insensitive)
      return [...arr, newString];   // we do not sort the array, the user can reorder it as needed
    });
  }

  /**
   * Detects a quick-entry token ('//', '!!', '@') as it is typed and asks the parent's
   * resolver for the text to insert. A cancelled resolve (null) strips the token again.
   */
  protected async onQuickEntryInput($event: CustomEvent): Promise<void> {
    const resolve = this.quickEntryResolver();
    if (!resolve || this.isSettingQuickEntryValue) return;
    const input = this.stringInput();
    if (!input) return;
    const value = String($event?.detail?.value ?? '');
    const trigger = this.quickEntryService.detectTrigger(value);
    if (!trigger) return;

    this.isSettingQuickEntryValue = true;
    try {
      const replacement = await resolve(trigger);
      const token = QuickEntryToken[trigger];
      input.value = replacement === null
        ? value.slice(0, -token.length)
        : this.quickEntryService.replaceToken(value, token, replacement);
    } finally {
      this.isSettingQuickEntryValue = false;
    }
    // Return focus to the input with the cursor after the inserted text, so the user
    // can just press Return to add the entry without reaching back to the input first.
    await this.focusInputEnd(input);
  }

  /** Focuses the ion-input and places the caret at the end of its current value. */
  private async focusInputEnd(input: IonInput): Promise<void> {
    await input.setFocus();
    const native = await input.getInputElement();
    const end = native.value.length;
    native.setSelectionRange(end, end);
  }

  private resetInput(): void {
    const input = this.stringInput();
    if (input) {
      input.value = '';
    }
  }

  public remove(index: number): void {
    this.strings.update(arr => {
      const newArr = [...arr];
      newArr.splice(index, 1);
      return newArr;
    });
  }

  public async copy(data: string | number | undefined, confirmation?: string): Promise<void> {
    await copyToClipboardWithConfirmation(this.toastController, data ?? '', confirmation);
  }

  public async edit(text: string, index: number): Promise<void> {
    const changedText = await okrPrompt(this.alertController, this.i18n.string_edit(), '', this.i18n.ok(), this.i18n.cancel(), text);
    if (changedText) {
      this.strings.update(arr => arr.map((t, i) => i === index ? changedText : t));
    }
  }

  /**
   * Finish the reorder and position the item in the DOM based on where the gesture ended.
   * @param ev the custom dom event with the reordered items
   */
  reorder(ev: CustomEvent<ItemReorderEventDetail>) {
    this.strings.set(ev.detail.complete(this.strings()));
  }

  readonly maskPredicate: MaskitoElementPredicate = async (el) => (el as unknown as HTMLIonInputElement).getInputElement();
}

