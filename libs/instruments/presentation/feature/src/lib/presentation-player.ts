import { computed, Signal, signal } from '@angular/core';

import { PresentationModel, PresentationStop } from '@okr/shared-models';

import { Camera, cameraForRect, dwellFor, effectiveStops, interpolateCamera, itemsBounds, legCameraAt, nextStopIndex, prevStopIndex, stopRect } from '@okr/instruments-presentation-util';

/** In a `pan` leg the zoom stays at the start value until this fraction of the leg. */
const PAN_ZOOM_FROM = 0.8;

const ORIGIN: Camera = { x: 0, y: 0, zoom: 1, rotation: 0 };

/** One running camera move into the stop at `index`. */
interface Leg {
  stop: PresentationStop;
  from: Camera;
  to: Camera;
  overview: Camera | undefined; // set when the leg zooms out to the whole canvas halfway
  start: number;                // clock time the leg began
  duration: number;
}

/**
 * The camera controller of the player and the presenter view — a plain class (no DI) so it can be
 * driven by a fake clock in tests and shared by several views.
 *
 * - `now` is the clock (`performance.now`), `schedule`/`cancel` the frame loop (`requestAnimationFrame`).
 *   A frame is only requested while a leg runs or auto mode waits for the dwell time to pass.
 * - A leg is the move INTO a stop; the stop's `transition`, `durationMs`, `easing` and `viaOverview`
 *   shape it. `next`/`prev`/`goTo` during a running leg first set the camera to that leg's end.
 * - `activeKey` names the item of the stop the camera rests on; it is '' while a leg runs, so a video
 *   only starts once the camera has arrived.
 */
export class PresentationPlayer {
  private readonly _index = signal(0);
  private readonly _count = signal(0);
  private readonly _camera = signal<Camera>(ORIGIN);
  private readonly _opacity = signal(1);
  private readonly _auto = signal(false);
  private readonly _activeKey = signal('');
  private readonly _animating = signal(false);

  /** The index of the current stop (the target while a leg runs). */
  public readonly index: Signal<number> = this._index.asReadonly();
  /** The number of stops (at least 1: an empty path plays the overview). */
  public readonly count: Signal<number> = this._count.asReadonly();
  public readonly camera: Signal<Camera> = this._camera.asReadonly();
  /** For 'fade': 1 → 0 → 1 over the leg; 1 otherwise. */
  public readonly opacity: Signal<number> = this._opacity.asReadonly();
  public readonly auto: Signal<boolean> = this._auto.asReadonly();
  /** The item of the stop the camera rests on ('' during a leg or at a non-item stop). */
  public readonly activeKey: Signal<string> = this._activeKey.asReadonly();
  public readonly animating: Signal<boolean> = this._animating.asReadonly();
  public readonly isFirst = computed(() => this._index() === 0);
  public readonly isLast = computed(() => this._index() >= this._count() - 1);

  private presentation: PresentationModel | undefined;
  private stops: PresentationStop[] = [];
  private viewportW = 0;
  private viewportH = 0;
  private leg: Leg | undefined;
  private dwellStart = 0;
  private frameId: number | undefined;
  private destroyed = false;

  constructor(
    private readonly now: () => number,
    private readonly schedule: (cb: () => void) => number,
    private readonly cancel: (id: number) => void,
  ) {}

  /*-------------------------- public API --------------------------------*/

  /** Shows the first stop at once (no leg); auto mode as the presentation asks. Needs a measured viewport. */
  public start(p: PresentationModel, viewportW: number, viewportH: number): void {
    if (this.destroyed) return;
    this.stopFrame();
    this.leg = undefined;
    this.presentation = p;
    this.stops = effectiveStops(p);
    this.viewportW = viewportW;
    this.viewportH = viewportH;
    this._count.set(this.stops.length);
    this._index.set(0);
    this._opacity.set(1);
    this._animating.set(false);
    this._camera.set(this.cameraFor(0));
    this._activeKey.set(this.itemKeyOf(0));
    this.dwellStart = this.now();
    this._auto.set(p.autoAdvance);
    if (p.autoAdvance) this.requestFrame();
  }

  public next(): void {
    if (!this.presentation) return;
    this.goTo(nextStopIndex(this._index(), this.stops.length, this.presentation.loop));
  }

  public prev(): void {
    this.goTo(prevStopIndex(this._index(), this.stops.length));
  }

  /** Moves to stop `i` (clamped) with the leg of that stop; a running leg is finished first. */
  public goTo(i: number): void {
    if (!this.presentation || this.destroyed) return;
    const target = Math.min(Math.max(0, Math.round(i)), this.stops.length - 1);
    if (this.leg) this.finishLeg(this.now());
    if (target === this._index()) return;
    this.startLeg(target);
  }

  /** Auto mode: rest `dwellFor` the stop, then next(); ends on the last stop unless the presentation loops. */
  public setAuto(on: boolean): void {
    if (this.destroyed) return;
    this._auto.set(on);
    if (on) {
      if (!this.leg) this.dwellStart = this.now();
      this.requestFrame();
    } else if (!this.leg) {
      this.stopFrame();
    }
  }

  /** The viewport changed: the camera (and a running leg's end) is fitted to the new size, no new leg. */
  public resize(viewportW: number, viewportH: number): void {
    this.viewportW = viewportW;
    this.viewportH = viewportH;
    if (!this.presentation) return;
    if (this.leg) {
      this.leg.to = this.cameraFor(this._index());
      if (this.leg.overview) this.leg.overview = this.overviewCamera();
    } else {
      this._camera.set(this.cameraFor(this._index()));
    }
  }

  public destroy(): void {
    this.destroyed = true;
    this.stopFrame();
    this.leg = undefined;
    this._auto.set(false);
    this._animating.set(false);
  }

  /*-------------------------- legs --------------------------------*/

  private startLeg(target: number): void {
    const stop = this.stops[target];
    const from = this._camera();
    const to = this.cameraFor(target);
    this._index.set(target);
    this._activeKey.set('');
    const duration = Math.max(0, stop.durationMs ?? 0);
    if (stop.transition === 'cut' || duration === 0) {
      this._camera.set(to);
      this.arrive(this.now());
      return;
    }
    const overview = stop.viaOverview && stop.transition !== 'fade' ? this.overviewCamera() : undefined;
    this.leg = { stop, from, to, overview, start: this.now(), duration };
    this._animating.set(true);
    this.requestFrame();
  }

  /** Puts the camera on the running leg's end exactly (rotation as the stop has it, not the unwrapped one). */
  private finishLeg(at: number): void {
    const leg = this.leg;
    if (!leg) return;
    this.leg = undefined;
    this._camera.set(leg.to);
    this.arrive(Math.min(at, leg.start + leg.duration));
  }

  /** The camera rests on the current stop: its item becomes active and the dwell time starts. */
  private arrive(at: number): void {
    this._opacity.set(1);
    this._animating.set(false);
    this._activeKey.set(this.itemKeyOf(this._index()));
    this.dwellStart = at;
  }

  /** The camera (and opacity) at progress t (0…1) of the leg. */
  private applyLeg(leg: Leg, t: number): void {
    const easing = leg.stop.easing;
    switch (leg.stop.transition) {
      case 'fade':
        if (t < 0.5) {
          this._camera.set(leg.from);
          this._opacity.set(1 - 2 * t);
        } else {
          this._camera.set(leg.to);
          this._opacity.set(2 * t - 1);
        }
        return;
      case 'pan': {
        const fly = legCameraAt(leg.from, leg.to, leg.overview, t, easing);
        const zoom = t < PAN_ZOOM_FROM
          ? leg.from.zoom
          : interpolateCamera(leg.from, leg.to, (t - PAN_ZOOM_FROM) / (1 - PAN_ZOOM_FROM), easing).zoom;
        this._camera.set({ ...fly, zoom });
        return;
      }
      default:
        this._camera.set(legCameraAt(leg.from, leg.to, leg.overview, t, easing));
    }
  }

  /*-------------------------- frame loop --------------------------------*/

  private readonly tick = (): void => {
    this.frameId = undefined;
    if (this.destroyed || !this.presentation) return;
    const t = this.now();
    const leg = this.leg;
    if (leg) {
      const progress = leg.duration > 0 ? (t - leg.start) / leg.duration : 1;
      if (progress >= 1) this.finishLeg(t);
      else this.applyLeg(leg, Math.max(0, progress));
    }
    if (!this.leg && this._auto()) {
      const stop = this.stops[this._index()];
      if (t - this.dwellStart >= dwellFor(stop, this.presentation)) this.autoAdvance();
    }
    if (this.leg || this._auto()) this.requestFrame();
  };

  private autoAdvance(): void {
    if (!this.presentation) return;
    const i = this._index();
    const target = nextStopIndex(i, this.stops.length, this.presentation.loop);
    if (target === i && !this.presentation.loop) {
      this._auto.set(false); // the end of the path
      return;
    }
    this.startLeg(target);
  }

  private requestFrame(): void {
    if (this.frameId !== undefined || this.destroyed) return;
    this.frameId = this.schedule(this.tick);
  }

  private stopFrame(): void {
    if (this.frameId === undefined) return;
    this.cancel(this.frameId);
    this.frameId = undefined;
  }

  /*-------------------------- cameras --------------------------------*/

  private cameraFor(i: number): Camera {
    const p = this.presentation;
    const stop = this.stops[i];
    if (!p || !stop) return ORIGIN;
    return cameraForRect(stopRect(stop, p), this.viewportW, this.viewportH);
  }

  private overviewCamera(): Camera {
    return cameraForRect(itemsBounds(this.presentation?.items ?? []), this.viewportW, this.viewportH);
  }

  private itemKeyOf(i: number): string {
    const stop = this.stops[i];
    return stop?.kind === 'item' ? stop.itemKey : '';
  }
}
