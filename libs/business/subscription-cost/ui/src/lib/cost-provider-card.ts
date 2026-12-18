import { Component, computed, input, output } from '@angular/core';
import { IonCard, IonCardContent, IonIcon, IonNote } from '@ionic/angular';

import { AvatarPipe } from '@okr/avatar-ui';
import { CostCard, formatChf, MissingCostCard, SubscriptionCostI18n } from '@okr/business-subscription-cost-util';
import { SvgIconPipe } from '@okr/shared-pipes';
import { ImgDirective } from '@okr/shared-ui';

/**
 * One card of the provider grid (spec 1.198 §7.1): logo, name, segment, the latest complete month's
 * cost and the plan. With `missing` instead of `card` it is the grey «nicht erfasst» card of a
 * catalogue processor without a subscription (§6.3); tapping it asks to add one.
 */
@Component({
  selector: 'okr-cost-provider-card',
  imports: [AvatarPipe, SvgIconPipe, ImgDirective, IonCard, IonCardContent, IonIcon, IonNote],
  styles: [`
    ion-card { margin: 0; height: 100%; cursor: pointer; border: 2px solid transparent; }
    ion-card.selected { border-color: var(--ion-color-primary); }
    ion-card.missing { opacity: 0.6; background: var(--ion-color-light); }
    ion-card.cancelled { border-color: var(--ion-color-danger); background: rgba(var(--ion-color-danger-rgb), 0.08); }
    ion-card.cancelled.selected { border-color: var(--ion-color-primary); }
    .cancelled-note { font-size: 0.85em; color: var(--ion-color-danger); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    ion-card-content { display: flex; gap: 12px; align-items: center; }
    .logo { width: 40px; height: 40px; flex: 0 0 40px; border-radius: 50%; object-fit: contain; background: var(--ion-color-light); }
    ion-icon.logo { padding: 8px; box-sizing: border-box; }
    .text { flex: 1; min-width: 0; }
    .name { font-weight: 600; color: var(--ion-text-color); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .meta { font-size: 0.85em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .amount { font-weight: 600; white-space: nowrap; color: var(--ion-text-color); text-align: right; }
    .amount.estimate { opacity: 0.6; }
  `],
  template: `
    @if (card(); as card) {
      <ion-card button [class.selected]="selected()" [class.cancelled]="card.isCancelled" (click)="tapped.emit()">
        <ion-card-content>
          <img okrImg class="logo" src="{{ card.avatarKey | avatar:'org' }}" alt="" />
          <div class="text">
            <div class="name">{{ card.name }}</div>
            <ion-note class="meta">{{ meta() }}</ion-note>
            @if (card.isCancelled) {
              <div class="cancelled-note">{{ cancelledText() }}</div>
            }
          </div>
          <div class="amount" [class.estimate]="card.isEstimate" [title]="card.isEstimate ? i18n().card_estimate() : ''">
            CHF {{ amount() }}
          </div>
        </ion-card-content>
      </ion-card>
    } @else if (missing(); as missing) {
      <ion-card button class="missing" (click)="tapped.emit()">
        <ion-card-content>
          <ion-icon class="logo" src="{{ 'add-circle' | svgIcon }}" />
          <div class="text">
            <div class="name">{{ missing.name }}</div>
            <ion-note class="meta">{{ i18n().card_missing() }} · {{ i18n().add() }}</ion-note>
          </div>
        </ion-card-content>
      </ion-card>
    }
  `,
})
export class CostProviderCard {
  public readonly card = input<CostCard>();
  public readonly missing = input<MissingCostCard>();
  public readonly segmentLabel = input('');
  public readonly selected = input(false);
  public readonly i18n = input.required<SubscriptionCostI18n>();

  public readonly tapped = output<void>();

  protected readonly amount = computed(() => formatChf(this.card()?.amountChf ?? 0));
  protected readonly cancelledText = computed(() => this.i18n().card_cancelled().replace('{date}', this.card()?.endDate || '–'));
  protected readonly meta = computed(() => {
    const card = this.card();
    if (!card) return '';
    const plan = card.plan ? `${this.i18n().card_plan()} ${card.plan}` : '';
    return [card.subtitle, this.segmentLabel(), plan].filter(Boolean).join(' · ');
  });
}
