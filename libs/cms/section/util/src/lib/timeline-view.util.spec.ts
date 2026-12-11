import { describe, expect, it } from 'vitest';

import { ColorIonic, TimelineConfig } from '@okr/shared-models';
import { withTimelineDefaults } from './timeline-config.util';
import { TIMELINE_GEOMETRY, timelineColorName, timelineLinkKind, timelineView } from './timeline-view.util';

const DATES = ['20190604', '20200815', '20211101', '20230301', '20250217'];
const config = (over: Partial<TimelineConfig> = {}): TimelineConfig => ({ ...withTimelineDefaults(undefined), ...over });

describe('timelineLinkKind', () => {
  it('classifies in-app paths, http(s) urls and the rest', () => {
    expect(timelineLinkKind('/private/page')).toBe('route');
    expect(timelineLinkKind('https://example.org/x')).toBe('external');
    expect(timelineLinkKind('http://example.org')).toBe('external');
    expect(timelineLinkKind('//evil.org')).toBe('');
    expect(timelineLinkKind('javascript:alert(1)')).toBe('');
    expect(timelineLinkKind('')).toBe('');
    expect(timelineLinkKind(undefined)).toBe('');
  });
});

describe('timelineView', () => {
  it('legacy section: packed row, 224px apart, 200px label tail, no ticks', () => {
    const v = timelineView(config(), DATES, 1000);
    expect(v.cards).toBe(false);
    expect(v.vertical).toBe(false);
    expect(v.layout).toBe('row');
    expect(v.slots.map((s) => s.left)).toEqual([0, 224, 448, 672, 896]);
    expect(v.trackWidth).toBe(896 + 200);
    expect(v.ticks).toEqual([]);
  });

  it('angled falls back to stagger below 600px', () => {
    expect(timelineView(config({ labelLayout: 'angled' }), DATES, 375).layout).toBe('stagger');
    expect(timelineView(config({ labelLayout: 'angled' }), DATES, 800).layout).toBe('angled');
  });

  it('proportional stagger: fills the width, alternates levels and draws year ticks', () => {
    const g = TIMELINE_GEOMETRY.stagger;
    const v = timelineView(config({ labelLayout: 'stagger', spacing: 'proportional', yearTicks: true }), DATES, 1200);
    expect(v.trackWidth).toBe(1200);
    expect(v.slots[0].left).toBe(0);
    expect(v.slots.map((s) => s.level)).toEqual([0, 1, 0, 1, 0]);
    expect(v.ticks.map((t) => t.year)).toEqual([2020, 2021, 2022, 2023, 2024, 2025]);
    for (const t of v.ticks) expect(t.x).toBeGreaterThanOrEqual(g.inset);
  });

  it('no year ticks with even spacing', () => {
    expect(timelineView(config({ yearTicks: true, spacing: 'even' }), DATES, 1000).ticks).toEqual([]);
  });

  it('cards alternate above and below', () => {
    const v = timelineView(config({ source: 'entries' }), DATES, 1000);
    expect(v.cards).toBe(true);
    expect(v.slots.map((s) => s.level)).toEqual([0, 1, 0, 1, 0]);
  });

  it('vertical: even has no extra gaps (legacy), proportional attaches ticks to the following item', () => {
    expect(timelineView(config({ orientation: 'vertical' }), DATES, 1000).slots.every((s) => s.extraGap === 0)).toBe(true);
    const v = timelineView(config({ orientation: 'vertical', spacing: 'proportional', yearTicks: true }), DATES, 1000);
    expect(v.slots[0].extraGap).toBe(0);
    expect(v.slots.slice(1).every((s) => s.extraGap > 0)).toBe(true);
    expect(v.slots.flatMap((s) => s.ticksBefore)).toEqual([2020, 2021, 2022, 2023, 2024, 2025]);
    expect(v.slots[1].ticksBefore).toEqual([2020]);
  });

  it('vertical cards collapse to one column below 600px', () => {
    expect(timelineView(config({ orientation: 'vertical', source: 'entries' }), DATES, 375).singleColumn).toBe(true);
    expect(timelineView(config({ orientation: 'vertical', source: 'entries' }), DATES, 900).singleColumn).toBe(false);
  });

  it('empty list', () => {
    const v = timelineView(config(), [], 1000);
    expect(v.slots).toEqual([]);
    expect(v.trackWidth).toBe(200);
  });
});

describe('timelineColorName', () => {
  it('names the Ionic colour of a stored value', () => {
    expect(timelineColorName(ColorIonic.Primary)).toBe('primary');
    expect(timelineColorName(ColorIonic.Dark)).toBe('dark');
    expect(timelineColorName(99 as ColorIonic)).toBe('medium');
    expect(timelineColorName(undefined)).toBe('medium');
  });
});
