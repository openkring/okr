import { Component, input, output } from '@angular/core';

import { Card, CardDeck, cardId } from '@okr/games-schieber-util';

import { SchieberCard } from './schieber-card';

/**
 * The person's cards as one fanned row across the full width. A card is as wide as a fifth and a half
 * of the row (at most 170 px, and 22dvh so the table above keeps room on a landscape screen); when nine of those do not fit, they overlap just enough to fit, so the
 * rank in the corner stays visible. Legal cards lift and are tappable, the others are dimmed while it
 * is the person's turn.
 */
@Component({
  selector: 'okr-schieber-hand',
  standalone: true,
  imports: [SchieberCard],
  template: `
    <div class="sh">
      @for (c of cards(); track id(c)) {
        @let ok = !disabled() && legal().includes(id(c));
        <button type="button" class="sh-slot" [class.sh-ok]="ok" [class.sh-dim]="!disabled() && !ok"
          [disabled]="!ok" (click)="cardPlayed.emit(c)">
          <okr-schieber-card [card]="c" [playable]="ok" [deck]="deck()" />
        </button>
      }
    </div>
  `,
  styles: [`
    :host { display: block; container-type: inline-size; }
    .sh { --w: min(170px, 100cqw / 5.5, 22dvh); display: flex; justify-content: center; padding: calc(var(--w) * 0.16) 0 4px; }
    .sh-slot { all: unset; display: block; flex: 0 0 var(--w); width: var(--w); cursor: default; transition: transform 120ms ease; }
    .sh-slot + .sh-slot { margin-left: min(4px, (100cqw - 9 * var(--w)) / 8); }
    .sh-ok { cursor: pointer; transform: translateY(calc(var(--w) * -0.14)); }
    .sh-ok:focus-visible { outline: 2px solid var(--ion-color-primary, #3880ff); border-radius: 6px; }
    .sh-dim { opacity: 0.55; }
  `],
})
export class SchieberHand {
  public readonly cards = input<Card[]>([]);
  /** ids (`cardId`) of the cards that may be played now */
  public readonly legal = input<string[]>([]);
  public readonly disabled = input(false);
  public readonly deck = input<CardDeck>('de');
  public readonly cardPlayed = output<Card>();

  protected readonly id = cardId;
}
