import { Component, computed, input } from '@angular/core';

import { Card, Rank, Suit } from '@okr/games-schieber-util';

const RANK_MARK: Record<Rank, string> = { 6: '6', 7: '7', 8: '8', 9: '9', 10: '10', 11: 'U', 12: 'O', 13: 'K', 14: 'A' };

/**
 * One German-Swiss card as its own small SVG (viewBox 60 × 90): rank mark in the corners and the
 * suit symbol in the middle. Our own simple faces — no commercial deck artwork. `card = null`
 * draws the back.
 */
@Component({
  selector: 'okr-schieber-card',
  standalone: true,
  template: `
    <svg viewBox="0 0 60 90" [class]="'sc sc-' + size()" [class.sc-playable]="playable()" role="img" [attr.aria-label]="label()">
      <rect x="1" y="1" width="58" height="88" rx="6" [class]="card() ? 'sc-face' : 'sc-back'" />
      @if (card(); as c) {
        <text x="6" y="16" class="sc-rank" [class]="'sc-ink-' + c.suit">{{ mark() }}</text>
        <text x="54" y="84" class="sc-rank sc-rank-end" [class]="'sc-ink-' + c.suit">{{ mark() }}</text>
        <g transform="translate(30 47)">
          @switch (c.suit) {
            @case ('rosen') {
              @for (a of petals; track a) {
                <circle r="6.5" [attr.cx]="petalX(a)" [attr.cy]="petalY(a)" class="sc-rose" />
              }
              <circle r="5" class="sc-rose-heart" />
            }
            @case ('schellen') {
              <circle r="13" class="sc-bell" />
              <rect x="-13" y="-2.5" width="26" height="5" class="sc-bell-band" />
              <circle cy="7" r="2.5" class="sc-bell-dot" />
            }
            @case ('schilten') {
              <path d="M-13 -14 H13 V0 Q13 12 0 17 Q-13 12 -13 0 Z" class="sc-shield" />
              <path d="M-13 -5 H13 M-13 4 H12" class="sc-shield-band" />
            }
            @case ('eicheln') {
              <ellipse cy="4" rx="9" ry="12" class="sc-acorn" />
              <path d="M-11 -4 Q0 -16 11 -4 Z" class="sc-acorn-cap" />
              <path d="M0 -10 V-17" class="sc-acorn-stem" />
            }
          }
        </g>
      } @else {
        <rect x="7" y="7" width="46" height="76" rx="3" class="sc-back-inner" />
      }
    </svg>
  `,
  styles: [`
    :host { display: inline-block; line-height: 0; }
    .sc { display: block; height: auto; }
    .sc-m { width: 56px; }
    .sc-s { width: 40px; }
    .sc-face { fill: #fffdf6; stroke: #888; stroke-width: 1; }
    .sc-back { fill: #2f5d8a; stroke: #1d3d5c; stroke-width: 1; }
    .sc-back-inner { fill: none; stroke: #f3e7c4; stroke-width: 1.5; stroke-dasharray: 3 2; }
    .sc-rank { font: 700 13px system-ui, sans-serif; }
    .sc-rank-end { text-anchor: end; }
    .sc-ink-rosen, .sc-ink-schellen { fill: #b3261e; }
    .sc-ink-schilten, .sc-ink-eicheln { fill: #2a2a2a; }
    .sc-rose { fill: #c62828; }
    .sc-rose-heart { fill: #f2c94c; }
    .sc-bell { fill: #e8b923; stroke: #9a7410; stroke-width: 1; }
    .sc-bell-band { fill: #c62828; }
    .sc-bell-dot { fill: #5b3d00; }
    .sc-shield { fill: #2e7d32; stroke: #1b4d1e; stroke-width: 1; }
    .sc-shield-band { stroke: #f2c94c; stroke-width: 3; fill: none; }
    .sc-acorn { fill: #8d5a2b; }
    .sc-acorn-cap { fill: #4e7a2c; }
    .sc-acorn-stem { stroke: #4e7a2c; stroke-width: 2; }
    .sc-playable .sc-face { stroke: var(--ion-color-primary, #3880ff); stroke-width: 2.5; }
  `],
})
export class SchieberCard {
  public readonly card = input<Card | null>(null);
  public readonly playable = input(false);
  public readonly size = input<'s' | 'm'>('m');

  protected readonly petals = [0, 72, 144, 216, 288];
  protected readonly mark = computed(() => { const c = this.card(); return c ? RANK_MARK[c.rank] : ''; });
  protected readonly label = computed(() => { const c = this.card(); return c ? `${suitName(c.suit)} ${RANK_MARK[c.rank]}` : ''; });

  protected petalX(a: number): number { return 7 * Math.cos((a - 90) * Math.PI / 180); }
  protected petalY(a: number): number { return 7 * Math.sin((a - 90) * Math.PI / 180); }
}

const suitName = (s: Suit): string => s.charAt(0).toUpperCase() + s.slice(1);
