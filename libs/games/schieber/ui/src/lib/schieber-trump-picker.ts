import { Component, input, output } from '@angular/core';
import { IonButton } from '@ionic/angular';

import { SchieberI18n, TRUMP_MODES, TRUMP_MULTIPLIER, TrumpMode } from '@okr/games-schieber-util';

/** Inline panel (not a modal) for choosing trump: six choices with their multiplier, and «Schieben». */
@Component({
  selector: 'okr-schieber-trump-picker',
  standalone: true,
  imports: [IonButton],
  template: `
    <div class="tp">
      <div class="tp-title">{{ i18n().choose_trump() }}</div>
      <div class="tp-grid">
        @for (m of modes; track m) {
          <ion-button fill="outline" (click)="choose.emit(m)">{{ name(m) }} ×{{ multiplier[m] }}</ion-button>
        }
      </div>
      @if (canPush()) {
        <ion-button expand="block" color="medium" (click)="push.emit()">{{ i18n().push() }}</ion-button>
      }
    </div>
  `,
  styles: [`
    .tp { padding: 8px; }
    .tp-title { font-weight: 600; text-align: center; margin-bottom: 6px; }
    .tp-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 4px; }
  `],
})
export class SchieberTrumpPicker {
  public readonly canPush = input(false);
  public readonly i18n = input.required<SchieberI18n>();
  public readonly choose = output<TrumpMode>();
  public readonly push = output<void>();

  protected readonly modes = TRUMP_MODES;
  protected readonly multiplier = TRUMP_MULTIPLIER;
  protected name(m: TrumpMode): string { return this.i18n()[`trump_${m}`](); }
}
