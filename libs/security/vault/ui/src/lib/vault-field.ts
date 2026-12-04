import { Component, computed, effect, input, output, signal } from '@angular/core';
import { IonButton, IonButtons, IonIcon, IonItem, IonLabel } from '@ionic/angular';

import { SvgIconPipe } from '@okr/shared-pipes';
import { VaultI18n } from '@okr/security-vault-util';

import { VaultStrength } from './vault-strength';

/** Only http(s) links are opened; anything else (javascript:, data:, …) is shown but never followed. */
export function safeHttpUrl(value: string): string | undefined {
  const v = (value ?? '').trim();
  if (!v) return undefined;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(v) ? v : `https://${v}`;
  try {
    const u = new URL(withScheme);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : undefined;
  } catch {
    return undefined;
  }
}

/**
 * One field of a vault item in the detail view: label, value (masked when concealed), reveal, copy
 * and — for a website — open. Copying is the parent's job (the store clears the clipboard after 90 s).
 */
@Component({
  selector: 'okr-vault-field',
  standalone: true,
  imports: [SvgIconPipe, VaultStrength, IonItem, IonLabel, IonButtons, IonButton, IonIcon],
  styles: [`
    .value { font-family: var(--okr-mono-font, ui-monospace, monospace); white-space: pre-wrap; word-break: break-all; }
    .masked { letter-spacing: 2px; }
  `],
  template: `
    @if (value()) {
      <ion-item lines="full">
        <ion-label>
          <p>{{ label() }}</p>
          <h3 class="value" [class.masked]="isMasked()">{{ shown() }}</h3>
        </ion-label>
        <ion-buttons slot="end">
          @if (concealed()) {
            <ion-button (click)="revealed.set(!revealed())" [attr.aria-label]="revealed() ? i18n().detail_hide() : i18n().detail_reveal()" [title]="revealed() ? i18n().detail_hide() : i18n().detail_reveal()">
              <ion-icon slot="icon-only" src="{{ (revealed() ? 'eye-off' : 'eye-on') | svgIcon }}" />
            </ion-button>
          }
          @if (url(); as url) {
            <ion-button (click)="openUrl(url)" [attr.aria-label]="i18n().detail_open()" [title]="i18n().detail_open()">
              <ion-icon slot="icon-only" src="{{ 'link' | svgIcon }}" />
            </ion-button>
          }
          <ion-button (click)="copied.emit(value())" [attr.aria-label]="i18n().detail_copy()" [title]="i18n().detail_copy()">
            <ion-icon slot="icon-only" src="{{ 'copy' | svgIcon }}" />
          </ion-button>
        </ion-buttons>
      </ion-item>
      @if (showStrength()) {
        <okr-vault-strength [value]="value()" [i18n]="i18n()" />
      }
    }
  `,
})
export class VaultField {
  public readonly label = input.required<string>();
  public readonly value = input('');
  public readonly concealed = input(false);
  /** a website: offers «Website öffnen» for http(s) values */
  public readonly isUrl = input(false);
  public readonly showStrength = input(false);
  public readonly i18n = input.required<VaultI18n>();

  public readonly copied = output<string>();

  protected readonly revealed = signal(false);
  protected readonly isMasked = computed(() => this.concealed() && !this.revealed());
  protected readonly shown = computed(() => (this.isMasked() ? '••••••••' : this.value()));
  protected readonly url = computed(() => (this.isUrl() ? safeHttpUrl(this.value()) : undefined));

  constructor() {
    // another item in the same component instance: start masked again
    effect(() => {
      this.value();
      this.revealed.set(false);
    });
  }

  protected openUrl(url: string): void {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}
