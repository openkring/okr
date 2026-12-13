import { Component, computed, input } from '@angular/core';

import { CardDeck, PlayedCard, SchieberI18n, Seat, TrumpMode, trumpI18nKey } from '@okr/games-schieber-util';

import { SchieberCard } from './schieber-card';

/**
 * The table: four seats around the trick — 0 the person (bottom), 1 right, 2 partner (top), 3 left.
 * Between tricks the last completed trick stays visible, dimmed, until the next card is led.
 */
@Component({
  selector: 'okr-schieber-table',
  standalone: true,
  imports: [SchieberCard],
  template: `
    <div class="st">
      @for (seat of seats; track seat) {
        <div [class]="'st-seat st-p' + seat">
          <div class="st-name" [class.st-turn]="turn() === seat">{{ names()[seat] }}</div>
          @if (starter() === seat) {
            <div class="st-starter">{{ starterLabel() }}</div>
          }
          @if (notes()[seat]; as note) {
            <div class="st-note">{{ note }}</div>
          }
        </div>
      }
      <div class="st-felt" [class.st-old]="showsLast()">
        @for (p of shown(); track p.seat) {
          <div [class]="'st-card st-c' + p.seat"><okr-schieber-card [card]="p.card" [deck]="deck()" /></div>
        }
        @if (trump(); as t) {
          <div class="st-trump">{{ i18n().trump() }}: {{ trumpName(t) }}</div>
        }
        <div class="st-over"><ng-content /></div>
      </div>
    </div>
  `,
  styles: [`
    .st { display: grid; grid-template: auto 1fr auto / auto 1fr auto; gap: 4px; align-items: center; justify-items: center; padding: 4px 0; }
    .st-seat { display: flex; flex-direction: column; align-items: center; max-width: 30vw; }
    .st-starter { font-size: 0.75rem; font-weight: 600; color: var(--ion-color-primary, #3880ff); white-space: nowrap; }
    .st-note { font-size: 0.75rem; color: var(--ion-color-medium); text-align: center; white-space: normal; }
    .st-name { font-size: 0.9rem; font-weight: 600; padding: 2px 8px; border-radius: 10px; white-space: nowrap; max-width: 30vw; overflow: hidden; text-overflow: ellipsis; }
    /* projected content (the trump picker) covers the felt while trump is chosen */
    .st-over:empty { display: none; }
    .st-over { position: absolute; inset: 0; z-index: 3; display: flex; align-items: center; justify-content: center; padding: 6px; }
    .st-turn { background: var(--ion-color-primary, #3880ff); color: var(--ion-color-primary-contrast, #fff); }
    .st-p0 { grid-area: 3 / 2; }
    .st-p1 { grid-area: 2 / 3; }
    .st-p2 { grid-area: 1 / 2; }
    .st-p3 { grid-area: 2 / 1; }
    /* as large as the row allows, but low enough to leave room for the header, the score and the hand
       (whose card is at most 22dvh wide, see SchieberHand) on a landscape tablet */
    .st-felt { grid-area: 2 / 2; position: relative; aspect-ratio: 1.25; border-radius: 16px; background: #2e6b3f; container-type: inline-size;
      width: min(100%, 760px, max(260px, (100dvh - 215px - min(298px, 38.5dvh)) * 1.25)); }
    .st-old .st-card { opacity: 0.5; }
    /* a card is 28 % of the felt: the top and bottom cards overlap a little, as on a real table */
    .st-card { position: absolute; width: 28cqw; transform: translate(-50%, -50%); }
    .st-c0 { left: 50%; top: 71%; z-index: 1; }
    .st-c1 { left: 84.5%; top: 50%; }
    .st-c2 { left: 50%; top: 29%; }
    .st-c3 { left: 15.5%; top: 50%; }
    .st-trump { position: absolute; left: 8px; bottom: 6px; z-index: 2; font-size: max(0.8rem, 2.4cqw); font-weight: 600; color: #f3e7c4; }
  `],
})
export class SchieberTable {
  public readonly trick = input<PlayedCard[]>([]);
  public readonly lastTrick = input<PlayedCard[] | null>(null);
  /** display names in seat order */
  public readonly names = input<string[]>([]);
  public readonly turn = input<Seat | null>(null);
  public readonly trump = input<TrumpMode | null>(null);
  public readonly i18n = input.required<SchieberI18n>();
  public readonly deck = input<CardDeck>('de');
  /** the seat that starts the hand (it chooses trump or pushes, and leads the first trick) */
  public readonly starter = input<Seat | null>(null);
  /** the starter pushed: the partner chose the trump */
  public readonly pushed = input(false);
  /** per seat: a line under the name, e.g. the Weis it announced or has to show */
  public readonly notes = input<string[]>([]);

  protected readonly seats: Seat[] = [0, 1, 2, 3];
  protected readonly showsLast = computed(() => this.trick().length === 0 && !!this.lastTrick());
  protected readonly shown = computed(() => (this.showsLast() ? this.lastTrick() ?? [] : this.trick()));
  /** under the starter: the trump once chosen, else a mark that this seat starts; «geschoben» after a push */
  protected readonly starterLabel = computed(() => {
    const t = this.trump();
    const i = this.i18n();
    const label = t ? this.trumpName(t) : i.starts();
    return this.pushed() ? `${label} · ${i.pushed()}` : label;
  });
  protected trumpName(t: TrumpMode): string { return this.i18n()[trumpI18nKey(t, this.deck())](); }
}
