import { describe, expect, it } from 'vitest';
import { ColorIonic, TIMELINE_SECTION_SHAPE, type SectionModel, type TimelineConfig, type TimelineSection } from '@okr/shared-models';

import { newTimelineEntry } from './timeline-config.util';
import { isTimelineSectionChanged, openTimelineSection, timelinePropertiesToSave, timelineTypingTag, usesTimelineEditor } from './timeline-editor.util';

/** a section as Firestore returns it: no model defaults, only what was stored */
function stored(properties: Partial<TimelineConfig> | undefined, base: Partial<TimelineSection> = {}): TimelineSection {
  return { okey: 'sec', type: 'timeline', name: 'cal1', title: 'Geschichte', tenants: ['scs'], properties, ...base } as unknown as TimelineSection;
}

const withProps = (section: TimelineSection, patch: Partial<TimelineConfig>): TimelineSection => ({ ...section, properties: { ...section.properties, ...patch } });

describe('usesTimelineEditor', () => {
  const timeline = { type: 'timeline' } as SectionModel;
  it('opens for an editable timeline section with the gate open', () => {
    expect(usesTimelineEditor(timeline, false, true)).toBe(true);
  });
  it('not read-only, not behind a closed gate, not for other types', () => {
    expect(usesTimelineEditor(timeline, true, true)).toBe(false);
    expect(usesTimelineEditor(timeline, false, false)).toBe(false);
    expect(usesTimelineEditor({ type: 'people' } as SectionModel, false, true)).toBe(false);
  });
});

describe('openTimelineSection', () => {
  it('fills the legacy look and the fields the suite needs, and changes no stored value', () => {
    const section = stored({ orientation: 'vertical' });
    const opened = openTimelineSection(section);
    expect(opened.properties.orientation).toBe('vertical');
    expect(opened.properties.spacing).toBe('even');
    expect(opened.properties.entries).toEqual([]);
    expect(opened.subTitle).toBe('');
    expect(opened.title).toBe('Geschichte');
    expect(section.properties.spacing).toBeUndefined();
  });

  it('opens a section without properties', () => {
    expect(openTimelineSection(stored(undefined)).properties.source).toBe('calendar');
  });
});

describe('isTimelineSectionChanged', () => {
  it('an untouched legacy section is unchanged (no-change anti-goal)', () => {
    const legacy = stored({ orientation: 'horizontal' });
    const opened = openTimelineSection(legacy);
    expect(isTimelineSectionChanged(opened, opened)).toBe(false);
    // a copy as the editor may hold it after an undo
    expect(isTimelineSectionChanged(opened, openTimelineSection(legacy))).toBe(false);
  });

  it('a hide and a show again is no change', () => {
    const opened = openTimelineSection(stored({}));
    const shown = withProps(opened, { eventOverrides: [{ eventKey: 'e1', hidden: false, link: '' }] });
    expect(isTimelineSectionChanged(opened, shown)).toBe(false);
    expect(isTimelineSectionChanged(opened, withProps(opened, { eventOverrides: [{ eventKey: 'e1', hidden: true, link: '' }] }))).toBe(true);
  });

  it('sees a change of a look, a text or an entry', () => {
    const opened = openTimelineSection(stored({}));
    expect(isTimelineSectionChanged(opened, withProps(opened, { yearTicks: true }))).toBe(true);
    expect(isTimelineSectionChanged(opened, { ...opened, title: 'Neu' })).toBe(true);
    expect(isTimelineSectionChanged(opened, withProps(opened, { dateStyle: { size: 'l', color: ColorIonic.Primary } }))).toBe(true);
    const entries = withProps(opened, { source: 'entries', entries: [newTimelineEntry('20200101', 'a')] });
    expect(isTimelineSectionChanged(opened, entries)).toBe(true);
  });

  it('entries kept behind a calendar Zeitstrahl are dropped on save: no change', () => {
    const opened = openTimelineSection(stored({}));
    expect(isTimelineSectionChanged(opened, withProps(opened, { entries: [newTimelineEntry('20200101', 'a')] }))).toBe(false);
  });

  it('treats a missing and an empty text alike', () => {
    const opened = openTimelineSection({ ...TIMELINE_SECTION_SHAPE, okey: 'x' });
    expect(isTimelineSectionChanged(opened, { ...opened, intro: '' })).toBe(false);
  });
});

describe('timelineTypingTag', () => {
  const opened = openTimelineSection(stored({ source: 'entries', entries: [newTimelineEntry('20200101', 'a'), newTimelineEntry('20210101', 'b')] }));
  const entry = (patch: Record<string, unknown>): TimelineSection =>
    withProps(opened, { entries: opened.properties.entries.map((e) => (e.id === 'b' ? { ...e, ...patch } : e)) });

  it('tags typing in a section field', () => {
    expect(timelineTypingTag(opened, { ...opened, title: 'X' })).toBe('section:title');
  });

  it('tags typing in an entry text', () => {
    expect(timelineTypingTag(opened, entry({ title: 'T' }))).toBe('entry:b:title');
    expect(timelineTypingTag(opened, entry({ link: '/x' }))).toBe('entry:b:link');
  });

  it('no tag for a date, an image or two fields', () => {
    expect(timelineTypingTag(opened, entry({ date: '20220101' }))).toBeUndefined();
    expect(timelineTypingTag(opened, entry({ image: 'a.jpg' }))).toBeUndefined();
    expect(timelineTypingTag(opened, entry({ title: 'T', text: 'x' }))).toBeUndefined();
    expect(timelineTypingTag(opened, withProps(opened, { yearTicks: true }))).toBeUndefined();
  });

  it('tags typing in the link of an event, a new row included', () => {
    const cal = openTimelineSection(stored({}));
    const linked = withProps(cal, { eventOverrides: [{ eventKey: 'e1', hidden: false, link: '/' }] });
    expect(timelineTypingTag(cal, linked)).toBe('link:e1');
    expect(timelineTypingTag(linked, withProps(cal, { eventOverrides: [{ eventKey: 'e1', hidden: false, link: '/a' }] }))).toBe('link:e1');
    expect(timelineTypingTag(linked, withProps(cal, { eventOverrides: [{ eventKey: 'e1', hidden: true, link: '/' }] }))).toBeUndefined();
  });
});

describe('timelinePropertiesToSave', () => {
  const overrides = [{ eventKey: 'e1', hidden: true, link: '' }, { eventKey: 'e2', hidden: false, link: ' /news ' }];
  const base = openTimelineSection(stored({ source: 'calendar', eventOverrides: overrides }, { name: 'cal1', title: 'Alt' }));

  it('keeps the stored overrides and saves the rest when the same calendar reads as empty', () => {
    const now = { ...withProps(base, { eventOverrides: [] }), title: 'Neu' };
    const props = timelinePropertiesToSave(now, base, []);
    expect(props.eventOverrides).toEqual(base.properties.eventOverrides);
    expect(props.source).toBe('calendar');
  });

  it('drops the overrides when a newly chosen calendar has no events', () => {
    const now = { ...base, name: 'cal2' };
    expect(timelinePropertiesToSave(now, base, []).eventOverrides).toEqual([]);
  });

  it('filters the overrides by the events of a calendar that has some', () => {
    const props = timelinePropertiesToSave(base, base, ['e2', 'e3']);
    expect(props.eventOverrides).toEqual([{ eventKey: 'e2', hidden: false, link: '/news' }]);
  });

  it('drops the overrides of a Zeitstrahl with own entries', () => {
    const now = withProps(base, { source: 'entries' });
    expect(timelinePropertiesToSave(now, base, []).eventOverrides).toEqual([]);
  });
});
