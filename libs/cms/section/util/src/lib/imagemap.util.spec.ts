import { describe, expect, it } from 'vitest';

import { ButtonAction, ImageMapArea } from '@okr/shared-models';

import {
  areaCenter, circleFromDrag, clampPct, effectiveLayout, hasValidCoords, imageMapActionNeedsUrl, imageMapColorVar, imageMapRoute,
  isImageMapBrowseUrl, isImageMapNavigateUrl, moveArea, nextAreaLabel, polygonPoints, rectFromDrag, withImageMapDefaults,
} from './imagemap.util';

const area = (more: Partial<ImageMapArea>): ImageMapArea =>
  ({ id: 'a1', label: 'A', shape: 'point', coords: [10, 10], icon: '', action: { type: ButtonAction.None, url: '', altText: '' }, caption: '', values: {}, ...more });

describe('withImageMapDefaults', () => {
  it('fills a missing config', () => {
    const c = withImageMapDefaults(undefined);
    expect(c.panel).toBe('none');
    expect(c.layout).toBe('side');
    expect(c.areas).toEqual([]);
    expect(c.highlightOpacity).toBe(0.5);
  });
  it('coalesces area fields of legacy documents', () => {
    const c = withImageMapDefaults({ areas: [{ id: 'x', label: 'L', shape: 'rect', coords: [1, 2, 3, 4] } as ImageMapArea] });
    expect(c.areas[0].values).toEqual({});
    expect(c.areas[0].action.type).toBe(ButtonAction.None);
  });
});

describe('coordinates', () => {
  it('clamps and rounds', () => {
    expect(clampPct(-3)).toBe(0);
    expect(clampPct(120)).toBe(100);
    expect(clampPct(12.3456)).toBe(12.35);
    expect(clampPct(Number.NaN)).toBe(0);
  });
  it('checks shapes', () => {
    expect(hasValidCoords({ shape: 'point', coords: [1, 2] })).toBe(true);
    expect(hasValidCoords({ shape: 'rect', coords: [90, 0, 20, 10] })).toBe(false);
    expect(hasValidCoords({ shape: 'circle', coords: [50, 50, 0] })).toBe(false);
    expect(hasValidCoords({ shape: 'polygon', coords: [0, 0, 10, 0, 10, 10] })).toBe(true);
    expect(hasValidCoords({ shape: 'polygon', coords: [0, 0, 10, 0] })).toBe(false);
    expect(hasValidCoords({ shape: 'polygon', coords: [0, 0, 10, 0, 10, 110] })).toBe(false);
  });
  it('draws rectangles and circles from a drag', () => {
    expect(rectFromDrag(30, 40, 10, 20)).toEqual([10, 20, 20, 20]);
    expect(circleFromDrag(50, 50, 53, 54)).toEqual([50, 50, 5]);
    expect(circleFromDrag(50, 50, 50, 54, 2)).toEqual([50, 50, 2]);
  });
  it('finds the centre', () => {
    expect(areaCenter({ shape: 'rect', coords: [10, 10, 20, 40] })).toEqual({ x: 20, y: 30 });
    expect(areaCenter({ shape: 'polygon', coords: [0, 0, 30, 0, 0, 30] })).toEqual({ x: 10, y: 10 });
  });
  it('formats polygon points', () => {
    expect(polygonPoints([1, 2, 3, 4])).toBe('1,2 3,4');
  });
  it('moves an area but keeps it inside the image', () => {
    expect(moveArea(area({ shape: 'rect', coords: [80, 10, 15, 10] }), 10, 0).coords).toEqual([85, 10, 15, 10]);
    expect(moveArea(area({ shape: 'polygon', coords: [0, 0, 10, 0, 10, 10] }), -5, 3).coords).toEqual([0, 3, 10, 3, 10, 13]);
    expect(moveArea(area({ coords: [99, 1] }), 5, -5).coords).toEqual([100, 0]);
  });
});

describe('labels, layout and actions', () => {
  it('numbers new areas past the used labels', () => {
    expect(nextAreaLabel([area({ label: 'Bereich 2' })], 'Bereich')).toBe('Bereich 3');
    expect(nextAreaLabel([], 'Bereich')).toBe('Bereich 1');
  });
  it('stacks a side panel on phones', () => {
    expect(effectiveLayout('table', 'side', true)).toBe('below');
    expect(effectiveLayout('image', 'side', true)).toBe('replace');
    expect(effectiveLayout('image', 'side', false)).toBe('side');
    expect(effectiveLayout('table', 'replace', true)).toBe('replace');
  });
  it('tells routes from web addresses', () => {
    expect(isImageMapNavigateUrl('/public/@TID@-page')).toBe(true);
    expect(isImageMapNavigateUrl('https://x.ch')).toBe(false);
    expect(isImageMapBrowseUrl('https://x.ch/a')).toBe(true);
    expect(isImageMapBrowseUrl('x.ch')).toBe(false);
    expect(imageMapRoute('/private/@TID@/x', 'kring')).toBe('/private/kring/x');
  });
  it('knows which actions need a url', () => {
    expect(imageMapActionNeedsUrl(ButtonAction.Browse)).toBe(true);
    expect(imageMapActionNeedsUrl(ButtonAction.Zoom)).toBe(false);
    expect(imageMapActionNeedsUrl(ButtonAction.None)).toBe(false);
  });
  it('maps colours to CSS variables', () => {
    expect(imageMapColorVar(5)).toBe('var(--ion-color-danger)');
    expect(imageMapColorVar(undefined)).toBe('var(--ion-color-primary)');
  });
});
