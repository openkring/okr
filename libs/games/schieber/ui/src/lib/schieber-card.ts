import { Component, computed, inject, input, linkedSignal } from '@angular/core';

import { ENV } from '@okr/shared-config';
import { Card, CardDeck, cardImageUrl, Rank, Suit } from '@okr/games-schieber-util';
import { ImgDirective } from '@okr/shared-ui';

const RANK_MARK: Record<Rank, string> = { 6: '6', 7: '7', 8: '8', 9: '9', 10: '10', 11: 'U', 12: 'O', 13: 'K', 14: 'A' };

/**
 * One card, as wide as its host (the parent sizes it). The face is the chosen deck's picture
 * (`games/schieber/<deck>/<suit>-<rank>.webp` via imgix, kept in Storage, not in git); while that is
 * missing or fails to load, our own small SVG face stands in (viewBox 60 × 90): rank mark in the
 * corners and the suit symbol in the middle. `card = null` draws the back.
 */
@Component({
  selector: 'okr-schieber-card',
  standalone: true,
  imports: [ImgDirective],
  template: `
    @if (card() && src() && !failed()) {
      <img okrImg eager class="sc sc-img" [class.sc-playable]="playable()" [src]="src()" [alt]="label()" (error)="failed.set(true)" />
    } @else {
    <svg viewBox="0 0 60 90" class="sc" [class.sc-playable]="playable()" role="img" [attr.aria-label]="label()">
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
    }
  `,
  styles: [`
    :host { display: block; width: 100%; line-height: 0; }
    .sc { display: block; width: 100%; height: auto; }
    .sc-img { aspect-ratio: 2 / 3.1; object-fit: fill; border-radius: 6%/4%; box-shadow: 0 1px 3px rgba(0, 0, 0, 0.35); background: #fff; }
    .sc-img.sc-playable { outline: 3px solid var(--ion-color-primary, #3880ff); outline-offset: -1px; }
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
  public readonly deck = input<CardDeck>('de');
  private readonly imgixBaseUrl = inject(ENV).services.imgixBaseUrl;

  protected readonly src = computed(() => { const c = this.card(); return c && this.imgixBaseUrl ? cardImageUrl(this.imgixBaseUrl, this.deck(), c) : ''; });
  /** the picture did not load: the SVG face stands in until another card or deck is shown */
  protected readonly failed = linkedSignal({ source: this.src, computation: () => false });

  protected readonly petals = [0, 72, 144, 216, 288];
  protected readonly mark = computed(() => { const c = this.card(); return c ? RANK_MARK[c.rank] : ''; });
  protected readonly label = computed(() => { const c = this.card(); return c ? `${suitName(c.suit)} ${RANK_MARK[c.rank]}` : ''; });

  protected petalX(a: number): number { return 7 * Math.cos((a - 90) * Math.PI / 180); }
  protected petalY(a: number): number { return 7 * Math.sin((a - 90) * Math.PI / 180); }
}

const suitName = (s: Suit): string => s.charAt(0).toUpperCase() + s.slice(1);
