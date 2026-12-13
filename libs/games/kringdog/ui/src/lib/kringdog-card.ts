import { Component, computed, input } from '@angular/core';

import { Card, Suit } from '@okr/games-kringdog-util';

const SUIT_MARK: Record<Exclude<Suit, null>, string> = { S: '♠', H: '♥', D: '♦', C: '♣' };

/**
 * One KringDog card, as wide as its host (the parent sizes it). Our own simple face (viewBox 60 × 90):
 * the rank large in the middle, a small suit pip in two corners; a Joker shows the KringDog mark
 * (a ring with four marbles in the seat colours) and a star in the corners.
 */
@Component({
  selector: 'okr-kringdog-card',
  standalone: true,
  template: `
    <svg viewBox="0 0 60 90" class="kc" [class.kc-selected]="selected()" [class.kc-disabled]="disabled()"
      role="img" [attr.aria-label]="label()">
      <rect x="1" y="1" width="58" height="88" rx="6" class="kc-face" />
      @if (isJoker()) {
        <text x="7" y="16" class="kc-pip kc-joker-ink">★</text>
        <text x="53" y="84" class="kc-pip kc-pip-end kc-joker-ink">★</text>
        <g transform="translate(30 45)">
          <circle r="15" class="kc-mark-ring" />
          @for (m of markMarbles; track m.seat) {
            <circle r="4.5" [attr.cx]="m.x" [attr.cy]="m.y" [class]="'kc-mark-marble kc-seat-' + m.seat" />
          }
        </g>
      } @else {
        <text x="7" y="16" class="kc-pip" [class.kc-red]="isRed()">{{ pip() }}</text>
        <text x="53" y="84" class="kc-pip kc-pip-end" [class.kc-red]="isRed()">{{ pip() }}</text>
        <text x="30" y="56" class="kc-rank" [class.kc-red]="isRed()" [class.kc-rank-wide]="card().rank === '10'">{{ card().rank }}</text>
      }
    </svg>
  `,
  styles: [`
    :host { display: block; width: 100%; line-height: 0; }
    .kc { display: block; width: 100%; height: auto; }
    .kc-face { fill: #fffdf6; stroke: #888; stroke-width: 1; }
    .kc-rank { font: 700 34px system-ui, sans-serif; text-anchor: middle; fill: #2a2a2a; }
    .kc-rank-wide { font-size: 28px; }
    .kc-pip { font: 700 13px system-ui, sans-serif; fill: #2a2a2a; }
    .kc-pip-end { text-anchor: end; }
    .kc-red { fill: #b3261e; }
    .kc-joker-ink { fill: #7a4fb0; }
    .kc-mark-ring { fill: none; stroke: #7a4fb0; stroke-width: 2.5; }
    .kc-mark-marble { stroke: #fff; stroke-width: 1; }
    .kc-seat-0 { fill: var(--kd-seat-0, #2f6fd6); }
    .kc-seat-1 { fill: var(--kd-seat-1, #d64545); }
    .kc-seat-2 { fill: var(--kd-seat-2, #2e9e5b); }
    .kc-seat-3 { fill: var(--kd-seat-3, #e0a020); }
    .kc-selected .kc-face { stroke: var(--ion-color-primary, #3880ff); stroke-width: 3; }
    .kc-disabled { opacity: 0.5; }
  `],
})
export class KringDogCard {
  public readonly card = input.required<Card>();
  public readonly disabled = input(false);
  public readonly selected = input(false);

  /** the four marbles of the Joker mark, on the ring at 45°, 135°, 225° and 315° */
  protected readonly markMarbles = [0, 1, 2, 3].map(seat => {
    const a = (45 + 90 * seat) * Math.PI / 180;
    return { seat, x: 15 * Math.cos(a), y: 15 * Math.sin(a) };
  });

  protected readonly isJoker = computed(() => this.card().rank === 'JOKER');
  protected readonly isRed = computed(() => this.card().suit === 'H' || this.card().suit === 'D');
  protected readonly pip = computed(() => { const s = this.card().suit; return s ? SUIT_MARK[s] : ''; });
  protected readonly label = computed(() => (this.isJoker() ? 'Joker' : `${this.card().rank} ${this.pip()}`));
}
