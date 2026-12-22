import { describe, expect, it } from 'vitest';

import { PresentationModel, PresentationStop, PresentationStopKind, UserModel } from '@okr/shared-models';

import {
  canEditOnViewport,
  canEditPresentation,
  createItem,
  createPresentation,
  createStop,
  DEFAULT_ITEM_SIZE,
  dwellFor,
  effectiveStops,
  getPresentationIndex,
  moveStop,
  nextStopIndex,
  nextZ,
  prevStopIndex,
  removeItem,
} from './presentation.util';

function stop(kind: PresentationStopKind, itemKey = ''): PresentationStop {
  return createStop(kind, itemKey);
}

function withItems(keys: string[], stops: PresentationStop[] = []): PresentationModel {
  const p = createPresentation('t');
  p.items = keys.map((key, i) => ({ ...createItem('text', 0, 0, i), key }));
  p.stops = stops;
  return p;
}

function user(roles: Record<string, boolean>): UserModel {
  const u = new UserModel('t');
  u.roles = roles as UserModel['roles'];
  return u;
}

describe('presentation factories', () => {
  it('createPresentation sets the tenant and starts with an empty canvas and path', () => {
    const p = createPresentation('t1');
    expect(p.tenants).toEqual(['t1']);
    expect(p.items).toEqual([]);
    expect(p.stops).toEqual([]);
    expect(p.defaultDwellMs).toBe(5000);
  });

  it('createItem uses the default size of its kind and a fresh key', () => {
    const a = createItem('video', 10, 20, 3);
    const b = createItem('video', 10, 20, 3);
    expect(a).toMatchObject({ kind: 'video', x: 10, y: 20, z: 3, w: 640, h: 360, rotation: 0, text: '', refKey: '', url: '', color: '' });
    expect(a.key).not.toBe(b.key);
    expect(DEFAULT_ITEM_SIZE.frame).toEqual({ w: 1600, h: 900 });
    expect(DEFAULT_ITEM_SIZE.text).toEqual({ w: 400, h: 120 });
  });

  it('createStop flies in for one second with ease-in-out', () => {
    const s = createStop('item', 'a');
    expect(s).toMatchObject({ kind: 'item', itemKey: 'a', transition: 'fly', durationMs: 1000, easing: 'ease-in-out', viaOverview: false, dwellMs: 0, notes: '' });
    expect(createStop('overview').itemKey).toBe('');
  });

  it('nextZ is max z + 1, and 0 for an empty canvas', () => {
    expect(nextZ([])).toBe(0);
    expect(nextZ([createItem('text', 0, 0, 2), createItem('text', 0, 0, 7)])).toBe(8);
  });

  it('getPresentationIndex indexes the name and the item texts', () => {
    const p = withItems(['a']);
    p.name = 'Jahresbericht';
    p.items[0].text = 'Rückblick';
    expect(getPresentationIndex(p)).toContain('Jahresbericht');
    expect(getPresentationIndex(p)).toContain('Rückblick');
  });
});

describe('presentation path', () => {
  it('removeItem drops the item and every stop that frames it', () => {
    const p = withItems(['a', 'b'], [stop('item', 'a'), stop('overview'), stop('item', 'b')]);
    const out = removeItem(p, 'a');
    expect(out.items.map(i => i.key)).toEqual(['b']);
    expect(out.stops.map(s => s.kind + ':' + s.itemKey)).toEqual(['overview:', 'item:b']);
  });

  it('removeItem does not mutate its input', () => {
    const p = withItems(['a'], [stop('item', 'a')]);
    removeItem(p, 'a');
    expect(p.items.length).toBe(1);
    expect(p.stops.length).toBe(1);
  });

  it('effectiveStops gives one overview stop for an empty path', () => {
    expect(effectiveStops(createPresentation('t')).map(s => s.kind)).toEqual(['overview']);
  });

  it('effectiveStops returns the path itself when it has stops', () => {
    const p = withItems(['a'], [stop('item', 'a')]);
    expect(effectiveStops(p)).toEqual(p.stops);
  });

  it('nextStopIndex stays on the last stop without loop and wraps with loop', () => {
    expect(nextStopIndex(2, 3, false)).toBe(2);
    expect(nextStopIndex(2, 3, true)).toBe(0);
    expect(nextStopIndex(0, 3, false)).toBe(1);
    expect(prevStopIndex(0, 3)).toBe(0);
    expect(prevStopIndex(2, 3)).toBe(1);
  });

  it('dwellFor falls back to defaultDwellMs', () => {
    const p = createPresentation('t');
    expect(dwellFor({ ...stop('overview'), dwellMs: 0 }, p)).toBe(5000);
    expect(dwellFor({ ...stop('overview'), dwellMs: 1200 }, p)).toBe(1200);
  });

  it('moveStop reorders without losing stops', () => {
    const [a, b, c] = [stop('item', 'a'), stop('item', 'b'), stop('item', 'c')];
    const input = [a, b, c];
    expect(moveStop(input, 0, 2)).toEqual([b, c, a]);
    expect(moveStop(input, 2, 0)).toEqual([c, a, b]);
    expect(input).toEqual([a, b, c]);
  });

  it('moveStop ignores out-of-range indexes', () => {
    const input = [stop('item', 'a'), stop('item', 'b')];
    expect(moveStop(input, 0, 5)).toEqual(input);
    expect(moveStop(input, -1, 0)).toEqual(input);
  });
});

describe('presentation permissions', () => {
  it('canEditOnViewport is true from 768 px', () => {
    expect(canEditOnViewport(767)).toBe(false);
    expect(canEditOnViewport(768)).toBe(true);
  });

  it('canEditPresentation is for contentAdmins and admins only', () => {
    expect(canEditPresentation(undefined)).toBe(false);
    expect(canEditPresentation(user({ registered: true }))).toBe(false);
    expect(canEditPresentation(user({ registered: true, contentAdmin: true }))).toBe(true);
    expect(canEditPresentation(user({ registered: true, admin: true }))).toBe(true);
  });
});
