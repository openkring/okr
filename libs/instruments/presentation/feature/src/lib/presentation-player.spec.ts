import { beforeEach, describe, expect, it } from 'vitest';

import { PresentationModel, PresentationStop, PresentationTransition } from '@okr/shared-models';

import { Camera, cameraForRect, createItem, createStop, itemsBounds, legCameraAt, stopRect } from '@okr/instruments-presentation-util';

import { PresentationPlayer } from './presentation-player';

const W = 1000;
const H = 800;

/** A fake requestAnimationFrame: callbacks queue up until `frame()` runs them against the fake clock. */
class FakeClock {
  public time = 0;
  private nextId = 1;
  private queue = new Map<number, () => void>();

  public readonly now = (): number => this.time;
  public readonly schedule = (cb: () => void): number => {
    const id = this.nextId++;
    this.queue.set(id, cb);
    return id;
  };
  public readonly cancel = (id: number): void => {
    this.queue.delete(id);
  };

  public get pending(): number {
    return this.queue.size;
  }

  /** Run one frame: the callbacks queued so far (callbacks they schedule run in the next frame). */
  public frame(): void {
    const due = [...this.queue.values()];
    this.queue.clear();
    for (const cb of due) cb();
  }

  /** Move the clock forward by `ms` and run one frame at the new time. */
  public advance(ms: number): void {
    this.time += ms;
    this.frame();
  }

  /** Move the clock forward in 100 ms frames. */
  public run(ms: number, step = 100): void {
    for (let t = 0; t < ms; t += step) this.advance(Math.min(step, ms - t));
  }
}

function stopFor(itemKey: string, transition: PresentationTransition = 'fly', patch: Partial<PresentationStop> = {}): PresentationStop {
  return { ...createStop('item', itemKey), key: 's-' + itemKey, transition, durationMs: 1000, easing: 'linear', ...patch };
}

/** Three items of different sizes far apart, one stop per item. */
function presentation(transition: PresentationTransition = 'fly', patch: Partial<PresentationModel> = {}): PresentationModel {
  const items = [
    { ...createItem('text', 0, 0, 0), key: 'a', w: 400, h: 200 },
    { ...createItem('video', 3000, 1000, 1), key: 'b', w: 1600, h: 900 },
    { ...createItem('text', -2000, 4000, 2), key: 'c', w: 200, h: 100, rotation: 20 },
  ];
  return Object.assign(new PresentationModel('scs'), {
    okey: 'p1',
    items,
    stops: [stopFor('a', transition), stopFor('b', transition), stopFor('c', transition)],
    defaultDwellMs: 2000,
    ...patch,
  });
}

function cam(p: PresentationModel, i: number, w = W, h = H): Camera {
  return cameraForRect(stopRect(p.stops[i], p), w, h);
}

function between(v: number, a: number, b: number): boolean {
  return v > Math.min(a, b) && v < Math.max(a, b);
}

describe('PresentationPlayer', () => {
  let clock: FakeClock;
  let player: PresentationPlayer;

  beforeEach(() => {
    clock = new FakeClock();
    player = new PresentationPlayer(clock.now, clock.schedule, clock.cancel);
  });

  it('start shows the first stop without a leg', () => {
    const p = presentation();
    player.start(p, W, H);
    expect(player.index()).toBe(0);
    expect(player.camera()).toEqual(cam(p, 0));
    expect(player.activeKey()).toBe('a');
    expect(player.auto()).toBe(false);
    expect(clock.pending).toBe(0);
  });

  it('next during a running leg finishes it and starts the next one', () => {
    const p = presentation();
    player.start(p, W, H);
    player.next();
    expect(player.index()).toBe(1);
    expect(player.activeKey()).toBe('');
    clock.advance(500);
    expect(between(player.camera().x, cam(p, 0).x, cam(p, 1).x)).toBe(true);

    player.next();
    expect(player.index()).toBe(2);
    expect(player.camera()).toEqual(cam(p, 1)); // the interrupted leg's end

    clock.advance(500);
    expect(between(player.camera().x, cam(p, 1).x, cam(p, 2).x)).toBe(true);
    expect(player.activeKey()).toBe('');

    clock.advance(600);
    expect(player.camera()).toEqual(cam(p, 2));
    expect(player.activeKey()).toBe('c');
    expect(clock.pending).toBe(0);
  });

  it('auto mode advances after dwellFor and stops at the end without loop', () => {
    const p = presentation('fly', { autoAdvance: true });
    player.start(p, W, H);
    expect(player.auto()).toBe(true);

    clock.run(1900);
    expect(player.index()).toBe(0);
    clock.run(200);
    expect(player.index()).toBe(1); // dwell 2000 ms over
    clock.run(900);                 // the leg (1000 ms, started at 2000)
    expect(player.camera()).toEqual(cam(p, 1));
    clock.run(1900);
    expect(player.index()).toBe(1);
    clock.run(200);
    expect(player.index()).toBe(2);
    clock.run(1000 + 2000 + 5000);
    expect(player.index()).toBe(2);
    expect(player.camera()).toEqual(cam(p, 2));
    expect(player.auto()).toBe(false);
    expect(clock.pending).toBe(0);
  });

  it('auto mode uses the stop\'s own dwell time', () => {
    const p = presentation('cut', { autoAdvance: true });
    p.stops[0].dwellMs = 500;
    player.start(p, W, H);
    clock.run(600);
    expect(player.index()).toBe(1);
  });

  it('auto mode wraps to 0 with loop', () => {
    const p = presentation('cut', { autoAdvance: true, loop: true });
    player.start(p, W, H);
    clock.run(2000);
    expect(player.index()).toBe(1);
    clock.run(2000);
    expect(player.index()).toBe(2);
    clock.run(2000);
    expect(player.index()).toBe(0);
    expect(player.camera()).toEqual(cam(p, 0));
    expect(player.auto()).toBe(true);
  });

  it('setAuto switches the timer on and off', () => {
    const p = presentation('cut');
    player.start(p, W, H);
    player.setAuto(true);
    clock.run(2000);
    expect(player.index()).toBe(1);
    player.setAuto(false);
    clock.frame();
    clock.run(5000);
    expect(player.index()).toBe(1);
    expect(clock.pending).toBe(0);
  });

  it('cut jumps without intermediate cameras', () => {
    const p = presentation('cut');
    player.start(p, W, H);
    player.next();
    expect(player.index()).toBe(1);
    expect(player.camera()).toEqual(cam(p, 1));
    expect(player.activeKey()).toBe('b');
    expect(player.opacity()).toBe(1);
    expect(clock.pending).toBe(0);
  });

  it('fade swaps the camera at half time with opacity 0', () => {
    const p = presentation('fade');
    player.start(p, W, H);
    player.next();
    clock.advance(250);
    expect(player.camera()).toEqual(cam(p, 0));
    expect(player.opacity()).toBeCloseTo(0.5);
    clock.advance(249);
    expect(player.camera()).toEqual(cam(p, 0));
    expect(player.opacity()).toBeCloseTo(0.002);
    clock.advance(1);
    expect(player.camera()).toEqual(cam(p, 1));
    expect(player.opacity()).toBeCloseTo(0);
    clock.advance(250);
    expect(player.camera()).toEqual(cam(p, 1));
    expect(player.opacity()).toBeCloseTo(0.5);
    clock.advance(250);
    expect(player.opacity()).toBe(1);
    expect(player.activeKey()).toBe('b');
  });

  it('fly passes through the overview when viaOverview is set', () => {
    const p = presentation();
    p.stops[1].viaOverview = true;
    player.start(p, W, H);
    player.next();
    clock.advance(500);
    const overview = cameraForRect(itemsBounds(p.items), W, H);
    expect(player.camera().zoom).toBeCloseTo(overview.zoom);
    expect(player.camera().x).toBeCloseTo(overview.x);
  });

  it('pan holds the zoom until the last 20 % of the leg', () => {
    const p = presentation('pan');
    player.start(p, W, H);
    const a = cam(p, 0);
    const b = cam(p, 1);
    expect(a.zoom).not.toBeCloseTo(b.zoom);
    player.next();
    clock.advance(500);
    expect(player.camera().zoom).toBe(a.zoom);
    expect(player.camera().x).toBeCloseTo(legCameraAt(a, b, undefined, 0.5, 'linear').x); // x/y as in fly
    clock.advance(290);
    expect(player.camera().zoom).toBe(a.zoom);
    clock.advance(110);
    expect(between(player.camera().zoom, a.zoom, b.zoom)).toBe(true);
    clock.advance(100);
    expect(player.camera()).toEqual(b);
  });

  it('goTo jumps to any stop by a leg and clamps the index', () => {
    const p = presentation();
    player.start(p, W, H);
    player.goTo(2);
    expect(player.index()).toBe(2);
    clock.run(1000);
    expect(player.camera()).toEqual(cam(p, 2));
    player.goTo(99);
    expect(player.index()).toBe(2);
    expect(clock.pending).toBe(0); // already there: no leg
    player.goTo(-5);
    expect(player.index()).toBe(0);
    clock.run(1000);
    expect(player.camera()).toEqual(cam(p, 0));
  });

  it('prev flies back and stays on the first stop', () => {
    const p = presentation();
    player.start(p, W, H);
    player.next();
    clock.run(1000);
    player.prev();
    expect(player.index()).toBe(0);
    clock.run(1000);
    expect(player.camera()).toEqual(cam(p, 0));
    expect(player.activeKey()).toBe('a');
    player.prev();
    expect(player.index()).toBe(0);
    expect(clock.pending).toBe(0);
  });

  it('resize recomputes the current camera without starting a leg', () => {
    const p = presentation();
    player.start(p, W, H);
    player.resize(2000, 500);
    expect(player.index()).toBe(0);
    expect(player.camera()).toEqual(cam(p, 0, 2000, 500));
    expect(clock.pending).toBe(0);
  });

  it('resize during a leg retargets the leg end', () => {
    const p = presentation();
    player.start(p, W, H);
    player.next();
    clock.advance(500);
    player.resize(2000, 500);
    clock.run(600);
    expect(player.camera()).toEqual(cam(p, 1, 2000, 500));
  });

  it('an empty path plays the overview', () => {
    const p = presentation('fly', { stops: [] });
    player.start(p, W, H);
    expect(player.count()).toBe(1);
    expect(player.camera()).toEqual(cameraForRect(itemsBounds(p.items), W, H));
  });

  it('destroy cancels the running frame', () => {
    const p = presentation();
    player.start(p, W, H);
    player.next();
    expect(clock.pending).toBe(1);
    player.destroy();
    expect(clock.pending).toBe(0);
    player.next();
    expect(clock.pending).toBe(0);
  });
});
