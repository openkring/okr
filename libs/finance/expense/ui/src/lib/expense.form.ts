import { Component, Signal, computed, effect, inject, input, model, output, signal } from '@angular/core';
import { form } from '@angular/forms/signals';
import {
  IonButton, IonCol, IonGrid, IonIcon, IonItem, IonLabel,
  IonList, IonRow, IonSelect, IonSelectOption, IonTextarea,
} from '@ionic/angular';

import { AvatarSelect } from '@okr/avatar-ui';
import { IBAN_INPUT_LENGTH } from '@okr/shared-constants';
import { AvatarInfo } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { ErrorNote, TextInput, TextInputI18n } from '@okr/shared-ui';
import { formatIban, IbanFormat, MODEL_SELECTOR, validateVestTree, vestErrors } from '@okr/shared-util-angular';

import { ALLOWED_CURRENCIES, AMOUNT_INPUT_LENGTH, ExpenseFormValue, expenseValidations, parseAmount } from '@okr/finance-expense-util';

export interface ExpenseFormI18n {
  abstract_label: Signal<string>;
  amount_label: Signal<string>;
  currency_label: Signal<string>;
  transfer_label: Signal<string>;
  transfer_me: Signal<string>;
  transfer_issuer: Signal<string>;
  transfer_member: Signal<string>;
  member_label: Signal<string>;
  member_select: Signal<string>;
  member_iban_hint: Signal<string>;
  iban_label: Signal<string>;
  iban_on: Signal<string>;
  iban_profile_hint: Signal<string>;
  iban_change: Signal<string>;
  note_label: Signal<string>;
  belege_label: Signal<string>;
  belege_pick: Signal<string>;
}

@Component({
  selector: 'okr-expense-form',
  standalone: true,
  imports: [
    TextInput, ErrorNote, AvatarSelect,
    IonGrid, IonRow, IonCol, IonItem, IonLabel,
    IonSelect, IonSelectOption, IonTextarea, IonList,
    IonButton, IonIcon,
    SvgIconPipe,
  ],
  template: `
    <form novalidate>

      <ion-grid>
        <ion-row>
          <ion-col size="12">
            <okr-text-input [i18n]="abstractI18n()" [value]="abstract()"
              (valueChange)="onFieldChange('abstract', $event)" [autofocus]="true" [readOnly]="false" />
            <okr-error-note [errors]="abstractErrors()" />
          </ion-col>
        </ion-row>

        <ion-row>
          <ion-col size="8">
            <okr-text-input [i18n]="amountI18n()" [value]="amountInput()"
              (valueChange)="onAmountChange($event)" [maxLength]="amountLength" [readOnly]="false" />
            <okr-error-note [errors]="amountErrors()" />
          </ion-col>
          <ion-col size="4">
            <ion-item>
              <ion-label>{{ i18n().currency_label() }}</ion-label>
              <ion-select [value]="currency()" (ionChange)="onFieldChange('currency', $event.detail.value)">
                @for (c of currencies; track c) {
                  <ion-select-option [value]="c">{{ c }}</ion-select-option>
                }
              </ion-select>
            </ion-item>
            <okr-error-note [errors]="currencyErrors()" />
          </ion-col>
        </ion-row>

        <ion-row>
          <ion-col size="12">
            <ion-item>
              <ion-label>{{ i18n().transfer_label() }}</ion-label>
              <ion-select [value]="transferTo()" (ionChange)="onFieldChange('transferTo', $event.detail.value)">
                <ion-select-option value="me">{{ i18n().transfer_me() }}</ion-select-option>
                <ion-select-option value="issuer">{{ i18n().transfer_issuer() }}</ion-select-option>
                @if (allowMember()) {
                  <ion-select-option value="member">{{ i18n().transfer_member() }}</ion-select-option>
                }
              </ion-select>
            </ion-item>
          </ion-col>
        </ion-row>

        @if (transferTo() === 'member') {
          <ion-row>
            <ion-col size="12">
              <okr-avatar-select name="member" [avatar]="memberAvatar()" [showAbsence]="false"
                [title]="i18n().member_label()" [note]="i18n().member_iban_hint()" [selectLabel]="i18n().member_select()"
                [clearable]="true" [readOnly]="false"
                (selectClicked)="selectMember()" (clearClicked)="onMemberChange(undefined)" />
              <okr-error-note [errors]="memberErrors()" />
            </ion-col>
          </ion-row>
        }

        @if (transferTo() === 'me') {
          <ion-row>
            <ion-col size="12">
              @if (hasFavoriteIban() && !editingIban()) {
                <ion-item lines="none">
                  <ion-label>
                    <h3>{{ i18n().iban_on() }} {{ formatIban(favoriteIban()) }}</h3>
                    <p class="hint">{{ i18n().iban_profile_hint() }}</p>
                  </ion-label>
                  <ion-button slot="end" fill="clear" (click)="startEditIban()" [title]="i18n().iban_change()">
                    <ion-icon slot="icon-only" color="medium" src="{{ 'cancel-circle' | svgIcon }}" />
                  </ion-button>
                </ion-item>
                <!-- Surface IBAN errors even while the saved favorite is shown read-only,
                     so an invalid stored IBAN can't silently block the save banner. -->
                <okr-error-note [errors]="ibanErrors()" />
              } @else {
                <okr-text-input [i18n]="ibanI18n()" [value]="iban()"
                  (valueChange)="onFieldChange('iban', $event)" [maxLength]="ibanLength" [readOnly]="false" />
                <okr-error-note [errors]="ibanErrors()" />
              }
            </ion-col>
          </ion-row>
        }

        <ion-row>
          <ion-col size="12">
            <ion-item>
              <ion-label>{{ i18n().belege_label() }}</ion-label>
            </ion-item>
            <ion-list>
              @for (f of files(); track f.name; let i = $index) {
                <ion-item>
                  <ion-label>{{ f.name }}</ion-label>
                  <ion-button slot="end" fill="clear" (click)="removeFile(i)">
                    <ion-icon src="{{ 'cancel' | svgIcon }}" slot="icon-only" />
                  </ion-button>
                </ion-item>
              }
            </ion-list>
            <ion-row>
              <ion-col>
                <ion-button fill="outline" [disabled]="isFull()" (click)="pickFiles.emit()">
                  {{ i18n().belege_pick() }}
                </ion-button>
              </ion-col>
            </ion-row>
          </ion-col>
        </ion-row>

        <ion-row>
          <ion-col size="12">
            <ion-item>
              <ion-label>{{ i18n().note_label() }}</ion-label>
              <ion-textarea [value]="note()" (ionInput)="onFieldChange('note', $event.detail.value)" [autoGrow]="true" />
            </ion-item>
          </ion-col>
        </ion-row>
      </ion-grid>
    </form>
  `,
})
export class ExpenseForm {
  public readonly i18n = input.required<ExpenseFormI18n>();
  /** The current user's favorite bank-account IBAN (''=none → the user must enter a new one). */
  public readonly favoriteIban = input<string>('');
  /** Offer 'an Mitglied' — true only when opened from the treasurer list (expense/all). */
  public readonly allowMember = input(false);
  public formData = model.required<ExpenseFormValue>();
  public files = model<File[]>([]);
  /** the most receipts an expense takes; the pick button is off once they are there. Unset = no cap */
  public readonly maxFiles = input<number | undefined>(undefined);

  public dirty = output<boolean>();
  public valid = output<boolean>();
  public pickFiles = output<void>();

  private readonly modelSelector = inject(MODEL_SELECTOR);
  protected readonly currencies = ALLOWED_CURRENCIES;
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly ibanLength = IBAN_INPUT_LENGTH;
  protected readonly amountLength = AMOUNT_INPUT_LENGTH;
  protected readonly formatIban = (iban: string) => formatIban(iban, IbanFormat.Friendly);

  // the suite takes only (model, field?), so the bridge gets it directly
  protected readonly expenseForm = form(this.formData, (path) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    validateVestTree(path, expenseValidations as any));

  private readonly result = vestErrors(this.expenseForm);
  protected readonly abstractErrors = computed(() => this.result().getErrors('abstract'));
  protected readonly amountErrors   = computed(() => this.result().getErrors('amountCHF'));
  protected readonly currencyErrors = computed(() => this.result().getErrors('currency'));
  protected readonly ibanErrors     = computed(() => this.result().getErrors('iban'));
  protected readonly memberErrors   = computed(() => this.result().getErrors('memberKey'));

  protected readonly isFull = computed(() => { const max = this.maxFiles(); return max !== undefined && this.files().length >= max; });

  protected readonly abstract = computed(() => this.formData()?.abstract);
  protected readonly currency = computed(() => this.formData()?.currency);
  protected readonly transferTo = computed(() => this.formData()?.transferTo);
  protected readonly iban = computed(() => this.formData()?.iban);
  protected readonly note = computed(() => this.formData()?.note);
  protected readonly memberAvatar = computed<AvatarInfo | undefined>(() => {
    const key = this.formData()?.memberKey ?? '';
    if (!key) return undefined;
    // AvatarSelect renders name1 + ' ' + name2, so the full name goes into name2
    return { key, name1: '', name2: this.formData()?.memberName ?? '', label: '', modelType: 'person', type: '', subType: '' };
  });

  /** The typed text, kept verbatim: re-deriving it from the number would rewrite the field while typing. */
  protected readonly amountInput = signal('');
  protected readonly hasFavoriteIban = computed(() => this.favoriteIban().trim().length > 0);
  // genuine local UI state (which IBAN widget is shown), not a formData field — stays a signal
  /** True once the user chose to redirect the transfer to a different IBAN than their saved one. */
  protected readonly editingIban = signal(false);

  /** Switch from the saved-IBAN display to a blank input so the user can enter a different IBAN. */
  protected startEditIban(): void {
    this.editingIban.set(true);
    this.onFieldChange('iban', '');
  }

  constructor() {
    effect(() => this.valid.emit(this.expenseForm().valid()));
  }

  protected abstractI18n = computed(() => ({
    name: 'abstract',
    label: this.i18n().abstract_label(),
    placeholder: '',
    helper: '',
  }) as TextInputI18n);

  protected amountI18n = computed(() => ({
    name: 'amountCHF',
    label: this.i18n().amount_label(),
    placeholder: '',
    helper: '',
  }) as TextInputI18n);

  protected ibanI18n = computed(() => ({
    name: 'iban',
    label: this.i18n().iban_label(),
    placeholder: '',
    helper: '',
  }) as TextInputI18n);

  protected onAmountChange(v: string): void {
    this.amountInput.set(v);
    this.onFieldChange('amountCHF', parseAmount(v));
  }

  protected onFieldChange(field: string, value: unknown): void {
    this.dirty.emit(true);
    this.formData.update(d => ({ ...d, [field]: value }));
  }

  /** Opens the person picker (members first); the picker is a feature-layer modal behind MODEL_SELECTOR. */
  protected async selectMember(): Promise<void> {
    const avatar = await this.modelSelector.selectPersonAvatar(undefined, undefined, false, true);
    if (avatar?.key) this.onMemberChange(avatar);
  }

  protected onMemberChange(avatar: AvatarInfo | undefined): void {
    this.dirty.emit(true);
    this.formData.update(d => ({
      ...d,
      memberKey: avatar?.key ?? '',
      memberName: avatar ? `${avatar.name1} ${avatar.name2}`.trim() : '',
    }));
  }

  protected removeFile(index: number): void {
    this.dirty.emit(true);
    this.files.update(fs => fs.filter((_, i) => i !== index));
  }
}
