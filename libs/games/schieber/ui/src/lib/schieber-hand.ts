import { Component, input, output } from '@angular/core';

import { Card, cardId } from '@okr/games-schieber-util';

import { SchieberCard } from './schieber-card';

/**
 * The person's cards as a fanned row. Nine 56 px cards overlap so they fit a 360 px screen; legal
 * cards lift and are tappable, the others are dimmed while it is the person's turn.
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
          <okr-schieber-card [card]="c" [playable]="ok" />
        </button>
      }
    </div>
  `,
  styles: [`
    .sh { display: flex; justify-content: center; padding: 14px 4px 4px; }
    .sh-slot { all: unset; cursor: default; transition: transform 120ms ease; }
    .sh-slot + .sh-slot { margin-left: -18px; }
    .sh-ok { cursor: pointer; transform: translateY(-10px); }
    .sh-ok:focus-visible { outline: 2px solid var(--ion-color-primary, #3880ff); border-radius: 6px; }
    .sh-dim { opacity: 0.55; }
    @media (min-width: 600px) { .sh-slot + .sh-slot { margin-left: -6px; } }
  `],
})
export class SchieberHand {
  public readonly cards = input<Card[]>([]);
  /** ids (`cardId`) of the cards that may be played now */
  public readonly legal = input<string[]>([]);
  public readonly disabled = input(false);
  public readonly cardPlayed = output<Card>();

  protected readonly id = cardId;
}
