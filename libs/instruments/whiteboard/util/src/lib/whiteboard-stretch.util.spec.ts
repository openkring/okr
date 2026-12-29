import { describe, expect, it } from 'vitest';

import { MIN_FIELD_SCALE, stretchTemplate, toTurnedPoint } from './whiteboard-stretch.util';
import { BLANK_WHITEBOARD, WHITEBOARD_TEMPLATES } from './whiteboard-templates';
import { zoneAtPoint } from './whiteboard.util';

const WITH_FIELDS = WHITEBOARD_TEMPLATES.filter(t => t.zones.length > 0);
const WINDOWS = [{ w: 1200, h: 1040 }, { w: 2400, h: 1300 }, { w: 1024, h: 700 }, { w: 375, h: 650 }];

describe('stretchTemplate', () => {
  it.each(WITH_FIELDS)('fills a large window exactly: $key', (template) => {
    const { template: shown } = stretchTemplate(template, { w: 1700, h: 1150 });
    expect(shown.width).toBeCloseTo(1700);
    expect(shown.height).toBeCloseTo(1150);
  });

  it.each(WITH_FIELDS)('keeps every point in its field and finds the way back: $key', (template) => {
    for (const window of WINDOWS) {
      const { template: shown, toShown, toStored } = stretchTemplate(template, window);
      for (const zone of template.zones) {
        for (const share of [0.01, 0.5, 0.99]) {
          const stored = { x: zone.x + zone.w * share, y: zone.y + zone.h * share };
          const point = toShown(stored);
          expect(zoneAtPoint(shown, point.x, point.y)).toBe(zone.id);
          expect(toStored(point).x).toBeCloseTo(stored.x);
          expect(toStored(point).y).toBeCloseTo(stored.y);
        }
      }
    }
  });

  it.each(WITH_FIELDS)('keeps the room for the axes and the margin: $key', (template) => {
    const { template: shown, toShown, toStored } = stretchTemplate(template, { w: 1700, h: 1150 });
    expect(shown.zones[0].x === 0 || Math.min(...shown.zones.map(z => z.x)) === Math.min(...template.zones.map(z => z.x))).toBe(true);
    expect(toShown({ x: 0, y: 0 })).toEqual({ x: 0, y: 0 });
    const corner = { x: template.width, y: template.height };
    expect(toStored(toShown(corner)).x).toBeCloseTo(corner.x);
    expect(toStored(toShown(corner)).y).toBeCloseTo(corner.y);
    for (const caption of template.captions ?? []) {
      const thickness = caption.isVertical ? 'w' : 'h';
      expect(shown.captions?.find(c => c.id === caption.id)?.[thickness]).toBeCloseTo(caption[thickness]);
    }
  });

  it.each(WITH_FIELDS)('does not make the fields too small on a phone: $key', (template) => {
    const { template: shown } = stretchTemplate(template, { w: 100, h: 100 });
    shown.zones.forEach((zone, i) => {
      expect(zone.w).toBeCloseTo(template.zones[i].w * MIN_FIELD_SCALE);
      expect(zone.h).toBeCloseTo(template.zones[i].h * MIN_FIELD_SCALE);
    });
  });

  it('leaves the blank wall and an unmeasured window alone', () => {
    expect(stretchTemplate(BLANK_WHITEBOARD, { w: 500, h: 500 }).template).toBe(BLANK_WHITEBOARD);
    const { template, toShown, toStored } = stretchTemplate(WITH_FIELDS[0], { w: 0, h: 0 });
    expect(template).toBe(WITH_FIELDS[0]);
    expect(toShown({ x: 3, y: 4 })).toEqual({ x: 3, y: 4 });
    expect(toStored({ x: 3, y: 4 })).toEqual({ x: 3, y: 4 });
  });
});

describe('toTurnedPoint', () => {
  it('has the top left corner of the turned board in the top right corner of the window', () => {
    expect(toTurnedPoint({ x: 400, y: 0 }, 400)).toEqual({ x: 0, y: 0 });
    expect(toTurnedPoint({ x: 400, y: 700 }, 400)).toEqual({ x: 700, y: 0 });
    expect(toTurnedPoint({ x: 0, y: 0 }, 400)).toEqual({ x: 0, y: 400 });
  });
});
