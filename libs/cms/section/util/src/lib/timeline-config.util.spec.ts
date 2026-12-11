import { describe, expect, it } from 'vitest';

import { CalEventModel, ColorIonic, TIMELINE_CONFIG_SHAPE, TimelineConfig } from '@okr/shared-models';
import {
  formatTimelineDate,
  newTimelineEntry,
  prepareTimelineForSave,
  timelineItems,
  toTimelineEntries,
  withTimelineDefaults,
} from './timeline-config.util';

const event = (over: Partial<CalEventModel> = {}): CalEventModel =>
  ({ okey: 'k1', name: 'Gründung', startDate: '20200101', url: '', ...over }) as CalEventModel;

const config = (over: Partial<TimelineConfig> = {}): TimelineConfig => ({ ...withTimelineDefaults(undefined), ...over });

describe('withTimelineDefaults', () => {
  it('fills the legacy look for a legacy document', () => {
    expect(withTimelineDefaults(undefined)).toEqual({
      orientation: 'horizontal',
      source: 'calendar',
      spacing: 'even',
      labelLayout: 'row',
      dateFormat: 'dayMonth',
      dateStyle: { size: 's', color: ColorIonic.Primary },
      titleStyle: { size: 'm', color: ColorIonic.Dark },
      yearTicks: false,
      axisColor: ColorIonic.Medium,
      entries: [],
      eventOverrides: [],
    });
  });

  it('keeps the configured orientation', () => {
    expect(withTimelineDefaults({ orientation: 'vertical' }).orientation).toBe('vertical');
  });

  it('coalesces nested style fields', () => {
    const c = withTimelineDefaults({ dateStyle: { size: 'l' } as TimelineConfig['dateStyle'] });
    expect(c.dateStyle).toEqual({ size: 'l', color: ColorIonic.Primary });
  });

  it('keeps configured values', () => {
    const c = withTimelineDefaults({ yearTicks: true, spacing: 'proportional' });
    expect(c.yearTicks).toBe(true);
    expect(c.spacing).toBe('proportional');
  });

  it('new sections get the modern look from TIMELINE_CONFIG_SHAPE', () => {
    expect(TIMELINE_CONFIG_SHAPE.spacing).toBe('proportional');
    expect(TIMELINE_CONFIG_SHAPE.labelLayout).toBe('stagger');
    expect(TIMELINE_CONFIG_SHAPE.dateFormat).toBe('dayMonthYear');
    expect(TIMELINE_CONFIG_SHAPE.yearTicks).toBe(true);
  });
});

describe('formatTimelineDate', () => {
  it('formats the four styles', () => {
    expect(formatTimelineDate('20250217', 'dayMonth')).toBe('17.2');
    expect(formatTimelineDate('20250217', 'dayMonthYear')).toBe('17.2.2025');
    expect(formatTimelineDate('20250217', 'monthYear')).toBe('Feb 2025');
    expect(formatTimelineDate('20250217', 'year')).toBe('2025');
  });

  it('returns an empty string for an invalid date', () => {
    expect(formatTimelineDate('', 'year')).toBe('');
    expect(formatTimelineDate('2025-13-40', 'dayMonth')).toBe('');
  });
});

describe('timelineItems (calendar)', () => {
  const events = [
    event({ okey: 'e2', name: 'Zwei', startDate: '20210101', url: 'https://img/2.jpg' }),
    event({ okey: 'e1', name: 'Eins', startDate: '20200101' }),
    event({ okey: 'e3', name: 'Ohne', startDate: '' }),
  ];

  it('sorts, drops undated events, draws labels without image', () => {
    const items = timelineItems(config(), events, false);
    expect(items.map((i) => i.key)).toEqual(['e1', 'e2']);
    expect(items[1]).toMatchObject({ kind: 'label', image: '', title: 'Zwei', hidden: false });
  });

  it('drops a hidden event, keeps it flagged when includeHidden', () => {
    const c = config({ eventOverrides: [{ eventKey: 'e2', hidden: true, link: '' }] });
    expect(timelineItems(c, events, false).map((i) => i.key)).toEqual(['e1']);
    const all = timelineItems(c, events, true);
    expect(all.map((i) => i.key)).toEqual(['e1', 'e2']);
    expect(all[1].hidden).toBe(true);
  });

  it('applies the override link', () => {
    const c = config({ eventOverrides: [{ eventKey: 'e1', hidden: false, link: '/x' }] });
    expect(timelineItems(c, events, false)[0].link).toBe('/x');
  });

  it('ignores a stale override', () => {
    const c = config({ eventOverrides: [{ eventKey: 'gone', hidden: true, link: '' }] });
    expect(timelineItems(c, events, false).map((i) => i.key)).toEqual(['e1', 'e2']);
  });

  it('handles undefined calevents', () => {
    expect(timelineItems(config(), undefined, true)).toEqual([]);
  });
});

describe('timelineItems (entries)', () => {
  const entry = (id: string, date: string) => ({ ...newTimelineEntry(date, id), title: id });

  it('sorts by date, equal dates keep stored order', () => {
    const c = config({ source: 'entries', entries: [entry('c', '20230101'), entry('a', '20200101'), entry('b', '20230101')] });
    const items = timelineItems(c, [], false);
    expect(items.map((i) => i.key)).toEqual(['a', 'c', 'b']);
    expect(items.every((i) => i.kind === 'card')).toBe(true);
  });

  it('sorts an invalid date last without throwing', () => {
    const c = config({ source: 'entries', entries: [entry('x', ''), entry('y', '2025-13-40'), entry('a', '20200101')] });
    expect(timelineItems(c, [], false).map((i) => i.key)).toEqual(['a', 'x', 'y']);
  });
});

describe('newTimelineEntry', () => {
  it('has empty text fields', () => {
    expect(newTimelineEntry('20250101', 'n1')).toEqual({
      id: 'n1', date: '20250101', title: '', subtitle: '', text: '', image: '', imageAlt: '', link: '',
    });
  });
});

describe('prepareTimelineForSave', () => {
  it('keeps only meaningful overrides of existing events', () => {
    const c = config({
      eventOverrides: [
        { eventKey: 'e1', hidden: false, link: '' },
        { eventKey: 'e2', hidden: true, link: '' },
        { eventKey: 'e3', hidden: false, link: '/x' },
        { eventKey: 'gone', hidden: true, link: '' },
      ],
    });
    expect(prepareTimelineForSave(c, ['e1', 'e2', 'e3']).eventOverrides.map((o) => o.eventKey)).toEqual(['e2', 'e3']);
  });

  it('empties the unused source in both directions', () => {
    const entries = [newTimelineEntry('20200101', 'a')];
    const overrides = [{ eventKey: 'e1', hidden: true, link: '' }];
    const cal = prepareTimelineForSave(config({ source: 'calendar', entries, eventOverrides: overrides }), ['e1']);
    expect(cal.entries).toEqual([]);
    expect(cal.eventOverrides).toHaveLength(1);
    const ent = prepareTimelineForSave(config({ source: 'entries', entries, eventOverrides: overrides }), ['e1']);
    expect(ent.eventOverrides).toEqual([]);
    expect(ent.entries).toHaveLength(1);
  });

  it('sorts entries by date and fills every field', () => {
    const c = prepareTimelineForSave(
      config({ source: 'entries', entries: [newTimelineEntry('20230101', 'b'), newTimelineEntry('20200101', 'a')] }),
      [],
    );
    expect(c.entries.map((e) => e.id)).toEqual(['a', 'b']);
    expect(c.dateStyle).toBeDefined();
  });
});

describe('toTimelineEntries', () => {
  it('sorts oldest first and maps url to the image', () => {
    const entries = toTimelineEntries([
      event({ okey: 'b', startDate: '20240301' }),
      event({ okey: 'a', startDate: '20200101', url: 'https://img/1.jpg' }),
    ]);
    expect(entries.map((e) => e.okey)).toEqual(['a', 'b']);
    expect(entries[0].imageUrl).toBe('https://img/1.jpg');
    expect(entries[1].imageUrl).toBe('');
  });

  it('drops events without a date', () => {
    expect(toTimelineEntries([event({ startDate: '' })])).toEqual([]);
  });

  it('returns an empty list for undefined', () => {
    expect(toTimelineEntries(undefined)).toEqual([]);
  });
});
