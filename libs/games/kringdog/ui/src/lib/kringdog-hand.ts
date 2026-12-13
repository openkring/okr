import { Component, input, output } from '@angular/core';

import { Card } from '@okr/games-kringdog-util';

import { KringDogCard } from './kringdog-card';

/**
 * The person's cards in one row across the full width (at most six). A card is a sixth and a half of
 * the row wide (at most 120 px, and 20dvh so the board keeps room on a landscape screen). Playable
 * cards are tappable, the others are greyed out; the selected card lifts.
 */
@Component({
  selector: 'okr-kringdog-hand',
  standalone: true,
  imports: [KringDogCard],
  template: `
    <div class="kh">
      @for (c of cards(); track c.id) {
        @let ok = playable().includes(c.id);
        @let sel = selectedId() === c.id;
        <button type="button" class="kh-slot" [class.kh-ok]="ok" [class.kh-sel]="sel"
          [disabled]="!ok" [attr.aria-pressed]="sel" (click)="cardClicked.emit(c.id)">
          <okr-kringdog-card [card]="c" [disabled]="!ok" [selected]="sel" [jokerLabel]="jokerLabel()" />
        </button>
      }
    </div>
  `,
  styles: [`
    :host { display: block; container-type: inline-size; }
    .kh { --w: min(120px, 100cqw / 6.5, 20dvh); display: flex; justify-content: center; gap: 4px; padding: calc(var(--w) * 0.2) 0 4px; }
    .kh-slot { all: unset; display: block; flex: 0 0 var(--w); width: var(--w); cursor: default; transition: transform 120ms ease; }
    .kh-ok { cursor: pointer; }
    .kh-ok:focus-visible { outline: 2px solid var(--ion-color-primary, #3880ff); border-radius: 6px; }
    .kh-sel { transform: translateY(calc(var(--w) * -0.18)); }
  `],
})
export class KringDogHand {
  public readonly cards = input<Card[]>([]);
  /** ids of the cards that may be played (or given) now */
  public readonly playable = input<number[]>([]);
  public readonly selectedId = input<number | null>(null);
  /** aria label of a Joker (i18n) */
  public readonly jokerLabel = input('Joker');
  public readonly cardClicked = output<number>();
}
