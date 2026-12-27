import { Component, computed, inject, input, output } from '@angular/core';
import { IonButton, IonCard, IonCardContent, IonCardHeader, IonCardTitle, IonIcon, IonItem, IonNote, IonSpinner } from '@ionic/angular';

import { SigningInfo } from '@okr/shared-models';
import { I18nService } from '@okr/shared-i18n';
import { SvgIconPipe } from '@okr/shared-pipes';
import { convertDateFormatToString, DateFormat, fill } from '@okr/shared-util-core';

import { CONTRACT_I18N_KEYS, ContractI18n, isNeutralNote, SigningAction, SigningNote, signingView } from '@okr/business-contract-util';

/** The online signature of a contract: how far it is, and what the treasurer can do about it (spec 1.246). */
@Component({
  selector: 'okr-contract-signing',
  standalone: true,
  imports: [SvgIconPipe, IonCard, IonCardHeader, IonCardTitle, IonCardContent, IonItem, IonNote, IonButton, IonIcon, IonSpinner],
  styles: [`
    @media (width <= 600px) { ion-card { margin: 5px;} }
    ion-card-title { font-size: 1rem; }
  `],
  template: `
    @if (shown(); as view) {
      <ion-card>
        <ion-card-header><ion-card-title>{{ i18n.sign_title() }}</ion-card-title></ion-card-header>
        <ion-card-content class="ion-no-padding">
          <ion-item lines="none"><ion-note>{{ text() }}</ion-note></ion-item>
          @if (busyText(); as busy) {
            <ion-item lines="none"><ion-spinner slot="start" name="crescent" /><ion-note role="status">{{ busy }}</ion-note></ion-item>
          } @else {
            @if (noteText(); as message) {
              <ion-item lines="none">
                <ion-note [color]="isNeutral() ? undefined : 'danger'" [attr.role]="isNeutral() ? 'status' : 'alert'">{{ message }}</ion-note>
              </ion-item>
            }
            @if (canEdit()) {
              @for (action of view.actions; track action) {
                @switch (action) {
                  @case ('check') {
                    <ion-button class="ion-margin-start" fill="clear" size="small" (click)="check.emit()">
                      <ion-icon slot="start" src="{{ 'sync' | svgIcon }}" />
                      {{ i18n.sign_check() }}
                    </ion-button>
                  }
                  @case ('withdraw') {
                    <ion-button class="ion-margin-start" fill="clear" size="small" color="danger" (click)="withdraw.emit()">
                      <ion-icon slot="start" src="{{ 'cancel' | svgIcon }}" />
                      {{ i18n.sign_withdraw() }}
                    </ion-button>
                  }
                  @case ('retry') {
                    <ion-button class="ion-margin-start" fill="clear" size="small" (click)="retry.emit()">
                      <ion-icon slot="start" src="{{ 'folder-open' | svgIcon }}" />
                      {{ i18n.sign_retry() }}
                    </ion-button>
                  }
                }
              }
            }
          }
        </ion-card-content>
      </ion-card>
    }
  `,
})
export class ContractSigning {
  protected readonly i18n = inject(I18nService).translateAll(CONTRACT_I18N_KEYS) as ContractI18n;

  /** the run of the newest file */
  public readonly signing = input<SigningInfo>();
  public readonly canEdit = input(false);
  /** the server does not know yet whether the signers were asked */
  public readonly isUnclear = input(false);
  /** the action that is under way */
  public readonly busy = input<SigningAction>();
  /** what came out of the last action, besides the state */
  public readonly note = input<SigningNote>();
  public readonly check = output<void>();
  public readonly withdraw = output<void>();
  public readonly retry = output<void>();

  /** a run that is over matters only to those who can send the contract again */
  protected readonly shown = computed(() => {
    const view = signingView(this.signing(), this.isUnclear());
    return view && (this.canEdit() || view.actions.length > 0) ? view : undefined;
  });
  protected readonly text = computed(() => {
    switch (this.shown()?.text) {
      case 'sent': {
        const date = convertDateFormatToString(this.signing()?.startedAt ?? '', DateFormat.StoreDateTime, DateFormat.ViewDate, false);
        return fill(this.i18n.sign_sent(), { date });
      }
      case 'unclear': return this.i18n.sign_error_unclear();
      case 'notFiled': return this.i18n.sign_notFiled();
      case 'rejected': return this.i18n.sign_rejected();
      case 'withdrawn': return this.i18n.sign_withdrawn();
      case 'failed': return this.i18n.sign_failed();
      default: return '';
    }
  });
  protected readonly busyText = computed(() => {
    switch (this.busy()) {
      case 'check': return this.i18n.sign_checking();
      case 'withdraw': return this.i18n.sign_withdrawing();
      case 'retry': return this.i18n.sign_filing();
      default: return '';
    }
  });
  protected readonly isNeutral = computed(() => isNeutralNote(this.note()));
  protected readonly noteText = computed(() => {
    const note = this.note();
    if (!note) return '';
    return isNeutralNote(note) ? this.i18n[`sign_${note}`]() : this.i18n[`sign_error_${note}`]();
  });
}
