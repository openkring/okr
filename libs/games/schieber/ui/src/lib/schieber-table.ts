import { Component, computed, input } from '@angular/core';

import { PlayedCard, SchieberI18n, Seat, TrumpMode } from '@okr/games-schieber-util';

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
        <div class="st-name" [class]="'st-name st-p' + seat" [class.st-turn]="turn() === seat">{{ names()[seat] }}</div>
      }
      <div class="st-felt" [class.st-old]="showsLast()">
        @for (p of shown(); track p.seat) {
          <div [class]="'st-card st-c' + p.seat"><okr-schieber-card [card]="p.card" size="s" /></div>
        }
        @if (trump(); as t) {
          <div class="st-trump">{{ i18n().trump() }}: {{ trumpName(t) }}</div>
        }
      </div>
    </div>
  `,
  styles: [`
    .st { display: grid; grid-template: auto 1fr auto / auto 1fr auto; gap: 4px; align-items: center; justify-items: center; padding: 4px; }
    .st-name { font-size: 0.85rem; padding: 2px 8px; border-radius: 10px; white-space: nowrap; max-width: 30vw; overflow: hidden; text-overflow: ellipsis; }
    .st-turn { background: var(--ion-color-primary, #3880ff); color: var(--ion-color-primary-contrast, #fff); }
    .st-p0 { grid-area: 3 / 2; }
    .st-p1 { grid-area: 2 / 3; }
    .st-p2 { grid-area: 1 / 2; }
    .st-p3 { grid-area: 2 / 1; }
    .st-felt { grid-area: 2 / 2; position: relative; width: 100%; max-width: 260px; aspect-ratio: 1.25; border-radius: 16px;
      background: #2e6b3f; }
    .st-old .st-card { opacity: 0.5; }
    .st-card { position: absolute; transform: translate(-50%, -50%); }
    .st-c0 { left: 50%; top: 72%; }
    .st-c1 { left: 76%; top: 50%; }
    .st-c2 { left: 50%; top: 28%; }
    .st-c3 { left: 24%; top: 50%; }
    .st-trump { position: absolute; left: 6px; bottom: 4px; font-size: 0.75rem; color: #f3e7c4; }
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

  protected readonly seats: Seat[] = [0, 1, 2, 3];
  protected readonly showsLast = computed(() => this.trick().length === 0 && !!this.lastTrick());
  protected readonly shown = computed(() => (this.showsLast() ? this.lastTrick() ?? [] : this.trick()));
  protected trumpName(t: TrumpMode): string { return this.i18n()[`trump_${t}`](); }
}
