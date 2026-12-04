import { Component, computed, input, output, signal } from '@angular/core';
import { IonButton, IonCol, IonGrid, IonIcon, IonItem, IonLabel, IonRange, IonRow } from '@ionic/angular';

import { SvgIconPipe } from '@okr/shared-pipes';
import { Checkbox, CheckboxI18n } from '@okr/shared-ui';
import { generatePassword, VaultI18n } from '@okr/security-vault-util';

import { VaultStrength } from './vault-strength';

export const GENERATOR_MIN_LENGTH = 12;
export const GENERATOR_MAX_LENGTH = 64;

/**
 * Generates a password (length 12–64, digits, symbols or pronounceable words) and hands it over on
 * «Übernehmen». Generating is local and needs no key; nothing is stored here.
 */
@Component({
  selector: 'okr-password-generator',
  standalone: true,
  imports: [SvgIconPipe, Checkbox, VaultStrength, IonGrid, IonRow, IonCol, IonItem, IonLabel, IonRange, IonButton, IonIcon],
  styles: [`
    .generated { font-family: ui-monospace, monospace; word-break: break-all; padding: 8px 16px; font-size: 15px; }
  `],
  template: `
    <ion-grid>
      <ion-row>
        <ion-col size="12">
          <div class="generated">{{ password() }}</div>
          <okr-vault-strength [value]="password()" [i18n]="i18n()" />
        </ion-col>
        <ion-col size="12">
          <ion-item lines="none">
            <ion-label>{{ i18n().generator_length() }}: {{ length() }}</ion-label>
          </ion-item>
          <ion-range [min]="minLength" [max]="maxLength" [step]="1" [value]="length()" [pin]="true"
            [attr.aria-label]="i18n().generator_length()"
            (ionChange)="setLength($event.detail.value)" />
        </ion-col>
        <ion-col size="12" size-md="4">
          <okr-checkbox [checked]="digits()" (checkedChange)="set('digits', $event)" [i18n]="digitsI18n()" [readOnly]="false" [toggle]="true" />
        </ion-col>
        <ion-col size="12" size-md="4">
          <okr-checkbox [checked]="symbols()" (checkedChange)="set('symbols', $event)" [i18n]="symbolsI18n()" [readOnly]="false" [toggle]="true" />
        </ion-col>
        <ion-col size="12" size-md="4">
          <okr-checkbox [checked]="words()" (checkedChange)="set('words', $event)" [i18n]="wordsI18n()" [readOnly]="false" [toggle]="true" />
        </ion-col>
        <ion-col size="6">
          <ion-button fill="clear" expand="block" (click)="regenerate()">
            <ion-icon slot="start" src="{{ 'reload' | svgIcon }}" />
            {{ i18n().generator_regenerate() }}
          </ion-button>
        </ion-col>
        <ion-col size="6">
          <ion-button expand="block" (click)="used.emit(password())">
            <ion-icon slot="start" src="{{ 'checkmark' | svgIcon }}" />
            {{ i18n().generator_use() }}
          </ion-button>
        </ion-col>
      </ion-row>
    </ion-grid>
  `,
})
export class PasswordGenerator {
  public readonly i18n = input.required<VaultI18n>();
  /** the generated password, on «Übernehmen» */
  public readonly used = output<string>();

  protected readonly minLength = GENERATOR_MIN_LENGTH;
  protected readonly maxLength = GENERATOR_MAX_LENGTH;
  protected readonly length = signal(20);
  protected readonly digits = signal(true);
  protected readonly symbols = signal(true);
  protected readonly words = signal(false);
  private readonly nonce = signal(0);

  /** regenerated whenever an option changes or «Neu erzeugen» is tapped */
  protected readonly password = computed(() => {
    this.nonce();
    return generatePassword({ length: this.length(), digits: this.digits(), symbols: this.symbols(), words: this.words() });
  });

  protected readonly digitsI18n = computed(() => ({ name: 'digits', label: this.i18n().generator_digits(), helper: '' }) as CheckboxI18n);
  protected readonly symbolsI18n = computed(() => ({ name: 'symbols', label: this.i18n().generator_symbols(), helper: '' }) as CheckboxI18n);
  protected readonly wordsI18n = computed(() => ({ name: 'words', label: this.i18n().generator_words(), helper: '' }) as CheckboxI18n);

  protected setLength(value: unknown): void {
    const n = typeof value === 'number' ? value : Number(value);
    if (Number.isFinite(n)) this.length.set(Math.min(GENERATOR_MAX_LENGTH, Math.max(GENERATOR_MIN_LENGTH, Math.round(n))));
  }

  protected set(option: 'digits' | 'symbols' | 'words', value: boolean): void {
    ({ digits: this.digits, symbols: this.symbols, words: this.words })[option].set(value);
  }

  protected regenerate(): void {
    this.nonce.update((n) => n + 1);
  }
}
