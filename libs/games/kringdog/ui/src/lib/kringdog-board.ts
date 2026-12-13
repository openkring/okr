import { Component, computed, input, output } from '@angular/core';

import { Card, Marble, MarbleRef, Rank, RING, Seat, startOf } from '@okr/games-kringdog-util';

import { KringDogCard } from './kringdog-card';

export type KringDogPresence = 'here' | 'away' | 'lost' | null;

interface Point { x: number; y: number }

/*
 * Geometry, in a 400 × 400 viewBox. The ring is a rounded square (half side 140, corner radius 60)
 * with its 64 holes evenly spaced along the outline. Each seat owns a corner: its start hole sits on
 * the corner's diagonal, its home lane of 4 runs from there along the diagonal towards the centre, its
 * kennel of 4 sits outside the ring in the board corner. Corners are numbered on screen, clockwise,
 * starting bottom left: 0 bottom left, 1 top left, 2 top right, 3 bottom right. The seat `bottomSeat`
 * gets corner 0; moving clockwise on the ring (increasing index) moves clockwise on screen too.
 */
const C = 200;
const HALF = 140;
const R = 60;
const STRAIGHT = 2 * (HALF - R);
const ARC = (Math.PI / 2) * R;
const PERIMETER = 4 * (STRAIGHT + ARC);
const SPACING = PERIMETER / RING;
const DIAG = Math.SQRT1_2;

/** point on the ring outline, `t` measured clockwise from the bottom point of the bottom-left corner arc */
function outlineAt(t: number): Point {
  let rest = ((t % PERIMETER) + PERIMETER) % PERIMETER;
  for (let k = 0; k < 4; k++) {
    const p = rotate({ x: C - (HALF - R), y: C + (HALF - R) }, k); // corner arc centre
    const a0 = (90 + 90 * k) * Math.PI / 180;
    if (rest <= ARC) {
      const a = a0 + rest / R;
      return { x: p.x + R * Math.cos(a), y: p.y + R * Math.sin(a) };
    }
    rest -= ARC;
    if (rest <= STRAIGHT) {
      // straight side after corner k, drawn for corner 0 (the left side, going up) and rotated
      const q = rotate({ x: C - HALF, y: C + (HALF - R) - rest }, k);
      return q;
    }
    rest -= STRAIGHT;
  }
  return { x: C, y: C + HALF };
}

/** rotates a point by `k` quarter turns clockwise (on screen) about the centre */
function rotate(p: Point, k: number): Point {
  let { x, y } = p;
  for (let i = 0; i < ((k % 4) + 4) % 4; i++) [x, y] = [C - (y - C), C + (x - C)];
  return { x, y };
}

/** the diagonal point of corner 0, the bottom seat's start hole */
const START0: Point = { x: C - (HALF - R) - R * DIAG, y: C + (HALF - R) + R * DIAG };
/** outward unit vector of corner 0 */
const OUT0: Point = { x: -DIAG, y: DIAG };
const HOME0: Point[] = [0, 1, 2, 3].map(i => ({ x: START0.x - (22 + 18 * i) * OUT0.x, y: START0.y - (22 + 18 * i) * OUT0.y }));
const KENNEL_MID0: Point = { x: START0.x + 42 * OUT0.x, y: START0.y + 42 * OUT0.y };
const KENNEL0: Point[] = [[-8, -8], [8, -8], [-8, 8], [8, 8]].map(([dx, dy]) => ({ x: KENNEL_MID0.x + dx, y: KENNEL_MID0.y + dy }));
const NAME0 = { x: 12, y: 392 };
const SEATS: Seat[] = [0, 1, 2, 3];
const NAME_MAX = 16;

const refKey = (r: MarbleRef): number => r.seat * 4 + r.n;

/**
 * The KringDog board as one SVG that scales to the width of its host. Colours belong to the real seats
 * (`--kd-seat-0` … `--kd-seat-3`, set on the host, overridable), so every phone shows the same colours;
 * the drawing turns so `bottomSeat` sits bottom left. Marbles in `selectable` light up and can be
 * tapped or reached with the keyboard; a marble that still blocks its start hole wears a ring.
 * The last played card shows in the centre, framed in its player's colour.
 */
@Component({
  selector: 'okr-kringdog-board',
  standalone: true,
  imports: [KringDogCard],
  template: `
    <div class="kb">
      <svg viewBox="0 0 400 400" class="kb-svg">
        <rect x="2" y="2" width="396" height="396" rx="24" class="kb-ground" />
        @for (c of corners(); track c.seat) {
          <path [attr.d]="tintPath" [attr.transform]="'rotate(' + 90 * c.corner + ' 200 200)'" [class]="'kb-tint kb-fill-' + c.seat" />
        }
        @for (h of ringHoles(); track $index) {
          <circle [attr.cx]="h.x" [attr.cy]="h.y" r="6" class="kb-hole" />
        }
        @for (c of corners(); track c.seat) {
          <circle [attr.cx]="c.start.x" [attr.cy]="c.start.y" r="8" [class]="'kb-start kb-stroke-' + c.seat" />
          @for (h of c.home; track $index) {
            <circle [attr.cx]="h.x" [attr.cy]="h.y" r="7" [class]="'kb-home kb-stroke-' + c.seat" />
          }
          @for (h of c.kennel; track $index) {
            <circle [attr.cx]="h.x" [attr.cy]="h.y" r="6.5" [class]="'kb-kennel kb-stroke-' + c.seat" />
          }
          @let p = presence()[c.seat];
          @if (p) {
            <circle [attr.cx]="c.dot.x" [attr.cy]="c.dot.y" r="5" [class]="'kb-presence kb-presence-' + p" />
          }
          <text [attr.x]="c.name.x" [attr.y]="c.name.y" [attr.text-anchor]="c.anchor" [class]="'kb-name kb-fill-' + c.seat">{{ c.label }}</text>
        }
        @for (m of placed(); track m.key) {
          <g class="kb-marble" [class.kb-selectable]="m.selectable" [style.transform]="'translate(' + m.x + 'px, ' + m.y + 'px)'"
            [attr.tabindex]="m.selectable ? 0 : null" [attr.role]="m.selectable ? 'button' : null"
            [attr.aria-label]="m.selectable ? m.label : null"
            (click)="clicked(m)" (keydown.enter)="clicked(m)" (keydown.space)="$event.preventDefault(); clicked(m)">
            @if (m.selectable) {
              <circle r="11" class="kb-halo" />
            }
            @if (m.blocking) {
              <circle r="10" [class]="'kb-block kb-stroke-' + m.seat" />
            }
            <circle r="7" [class]="'kb-ball kb-fill-' + m.seat" />
            <circle cx="-2.2" cy="-2.2" r="2" class="kb-shine" />
          </g>
        }
      </svg>
      @if (lastPlayed(); as lp) {
        <div class="kb-last" [style.border-color]="'var(--kd-seat-' + lp.seat + ')'">
          <okr-kringdog-card [card]="lp.card" />
          @if (lp.card.rank === 'JOKER') {
            <div class="kb-as">= {{ lp.as }}</div>
          }
        </div>
      }
    </div>
  `,
  styles: [`
    :host {
      display: block; width: 100%;
      --kd-seat-0: #2f6fd6; --kd-seat-1: #d64545; --kd-seat-2: #2e9e5b; --kd-seat-3: #e0a020;
    }
    .kb { position: relative; width: 100%; max-width: 640px; margin: 0 auto; container-type: inline-size; }
    .kb-svg { display: block; width: 100%; height: auto; }
    .kb-ground { fill: #f1e6cf; stroke: #b59b6a; stroke-width: 2; }
    .kb-tint { opacity: 0.18; }
    .kb-hole { fill: #d8c7a3; stroke: #a58b5a; stroke-width: 1; }
    .kb-start { fill: #fff8e8; stroke-width: 3; }
    .kb-home { fill: #fff8e8; stroke-width: 2; }
    .kb-kennel { fill: none; stroke-width: 1.5; stroke-dasharray: 2 2; }
    .kb-fill-0 { fill: var(--kd-seat-0); } .kb-stroke-0 { stroke: var(--kd-seat-0); }
    .kb-fill-1 { fill: var(--kd-seat-1); } .kb-stroke-1 { stroke: var(--kd-seat-1); }
    .kb-fill-2 { fill: var(--kd-seat-2); } .kb-stroke-2 { stroke: var(--kd-seat-2); }
    .kb-fill-3 { fill: var(--kd-seat-3); } .kb-stroke-3 { stroke: var(--kd-seat-3); }
    .kb-name { font: 700 15px system-ui, sans-serif; }
    .kb-presence { stroke: #fff; stroke-width: 1; }
    .kb-presence-here { fill: var(--ion-color-success, #2dd36f); }
    .kb-presence-away { fill: var(--ion-color-warning, #ffc409); }
    .kb-presence-lost { fill: var(--ion-color-danger, #eb445a); }
    .kb-marble { transition: transform 250ms ease; }
    .kb-ball { stroke: rgba(0, 0, 0, 0.55); stroke-width: 1; }
    .kb-shine { fill: rgba(255, 255, 255, 0.6); }
    .kb-block { fill: none; stroke-width: 2.5; }
    .kb-selectable { cursor: pointer; outline: none; }
    .kb-halo { fill: none; stroke: var(--ion-color-primary, #3880ff); stroke-width: 3; animation: kb-pulse 1.2s ease-in-out infinite; }
    .kb-selectable:focus-visible .kb-halo { stroke: #111; stroke-width: 4; }
    @keyframes kb-pulse { 50% { stroke-opacity: 0.35; } }
    @media (prefers-reduced-motion: reduce) { .kb-marble { transition: none; } .kb-halo { animation: none; } }
    /* the last played card: 13 % of the board wide, in the centre */
    .kb-last { position: absolute; left: 50%; top: 50%; width: 13cqw; transform: translate(-50%, -50%); padding: 2px; border: 3px solid; border-radius: 8px; background: #fff; }
    .kb-as { text-align: center; font: 700 max(0.7rem, 2.6cqw) system-ui, sans-serif; line-height: 1.3; }
  `],
})
export class KringDogBoard {
  public readonly marbles = input<Marble[]>([]);
  /** the real seat drawn at the bottom (the viewer's seat) */
  public readonly bottomSeat = input<Seat>(0);
  public readonly selectable = input<MarbleRef[]>([]);
  public readonly lastPlayed = input<{ seat: Seat; card: Card; as: Rank } | null>(null);
  /** display names in real seat order */
  public readonly seatNames = input<string[]>([]);
  /** live games: presence per real seat; null draws no dot (the person, a computer, a solo game) */
  public readonly presence = input<KringDogPresence[]>([null, null, null, null]);
  public readonly marbleClicked = output<MarbleRef>();

  /** a soft quarter disk in the board corner, drawn for corner 0 and turned */
  protected readonly tintPath = 'M2 398 L2 248 A150 150 0 0 1 152 398 Z';

  private readonly cornerOf = (seat: Seat): number => (seat - this.bottomSeat() + 4) % 4;

  protected readonly ringHoles = computed(() => {
    const offset = startOf(this.bottomSeat());
    return Array.from({ length: RING }, (_, i) => outlineAt(((i - offset + RING) % RING) * SPACING + ARC / 2));
  });

  protected readonly corners = computed(() => SEATS.map(seat => {
    const corner = this.cornerOf(seat);
    const left = corner < 2;
    const name = rotateName(corner);
    return {
      seat, corner,
      start: rotate(START0, corner),
      home: HOME0.map(p => rotate(p, corner)),
      kennel: KENNEL0.map(p => rotate(p, corner)),
      name: { x: left ? name.x + 10 : name.x - 10, y: name.y },
      dot: { x: name.x, y: name.y - 5 },
      anchor: left ? 'start' : 'end',
      label: shorten(this.seatNames()[seat] ?? ''),
    };
  }));

  private readonly selectableKeys = computed(() => new Set(this.selectable().map(refKey)));

  protected readonly placed = computed(() => {
    const holes = this.ringHoles();
    const corners = this.corners();
    const keys = this.selectableKeys();
    const names = this.seatNames();
    return this.marbles().map(m => {
      const c = corners[m.seat];
      const p = m.pos.at === 'ring' ? holes[m.pos.i] : m.pos.at === 'home' ? c.home[m.pos.i] : c.kennel[m.n];
      const ref: MarbleRef = { seat: m.seat, n: m.n };
      return {
        ref, key: refKey(ref), seat: m.seat, x: p.x, y: p.y, blocking: m.blocking,
        selectable: keys.has(refKey(ref)),
        label: `${names[m.seat] ?? ''} ${m.n + 1}`.trim(),
      };
    });
  });

  protected clicked(m: { ref: MarbleRef; selectable: boolean }): void {
    if (m.selectable) this.marbleClicked.emit(m.ref);
  }
}

/** where a corner's name goes: along the bottom or top edge, beside the kennel */
function rotateName(corner: number): Point {
  switch (corner) {
    case 0: return NAME0;
    case 1: return { x: 12, y: 22 };
    case 2: return { x: 388, y: 22 };
    default: return { x: 388, y: 392 };
  }
}

const shorten = (s: string): string => (s.length > NAME_MAX ? s.slice(0, NAME_MAX - 1) + '…' : s);
