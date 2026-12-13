import { Component, input, output } from '@angular/core';
import { IonButton } from '@ionic/angular';

import { CardDeck, MultiplierMode, SchieberI18n, TRUMP_MODES, TrumpMode, trumpI18nKey, trumpMultiplier } from '@okr/games-schieber-util';

/** Inline panel (not a modal) for choosing trump: six choices (with their multiplier unless all count once), and «Schieben». */
@Component({
  selector: 'okr-schieber-trump-picker',
  standalone: true,
  imports: [IonButton],
  template: `
    <div class="tp">
      <div class="tp-title">{{ i18n().choose_trump() }}</div>
      <div class="tp-grid">
        @for (m of modes; track m) {
          <ion-button fill="outline" (click)="choose.emit(m)">{{ name(m) }}@if (multipliers() === 'classic') { ×{{ multiplier(m) }} }</ion-button>
        }
      </div>
      @if (canPush()) {
        <ion-button expand="block" color="medium" (click)="push.emit()">{{ i18n().push() }}</ion-button>
      }
    </div>
  `,
  styles: [`
    :host { display: block; width: 100%; max-width: 460px; }
    .tp { padding: 8px; border-radius: 12px; background: var(--ion-background-color, #fff); box-shadow: 0 2px 10px rgba(0, 0, 0, 0.35); }
    .tp-title { font-weight: 600; text-align: center; margin-bottom: 6px; }
    .tp-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 2px; }
    .tp-grid ion-button { margin: 0; }
  `],
})
export class SchieberTrumpPicker {
  public readonly canPush = input(false);
  public readonly i18n = input.required<SchieberI18n>();
  public readonly deck = input<CardDeck>('de');
  /** ×1 for every trump shows no multiplier */
  public readonly multipliers = input<MultiplierMode>('classic');
  public readonly choose = output<TrumpMode>();
  public readonly push = output<void>();

  protected readonly modes = TRUMP_MODES;
  protected multiplier(m: TrumpMode): number { return trumpMultiplier(this.multipliers(), m); }
  protected name(m: TrumpMode): string { return this.i18n()[trumpI18nKey(m, this.deck())](); }
}
