import { describe, expect, it } from 'vitest';
import { ColorIonic, TIMELINE_SECTION_SHAPE, TimelineSection } from '@okr/shared-models';

import {
  TIMELINE_LINK_LENGTH,
  TIMELINE_SUBTITLE_LENGTH,
  TIMELINE_TEXT_LENGTH,
  TIMELINE_TITLE_LENGTH,
  timelineSectionValidations,
} from './timeline-section.validations';

const entry = (patch: Record<string, unknown> = {}) => ({ id: 'e1', date: '20250115', title: 'T', subtitle: '', text: '', image: '', imageAlt: '', link: '', ...patch });
const section = (props: Record<string, unknown> = {}, top: Record<string, unknown> = {}) =>
  ({ ...TIMELINE_SECTION_SHAPE, name: 'cal1', ...top, properties: { ...TIMELINE_SECTION_SHAPE.properties, ...props } }) as unknown as TimelineSection;
const entries = (...e: Record<string, unknown>[]) => section({ source: 'entries', entries: e });

describe('timelineSectionValidations', () => {
  it('accepts the defaults with a calendar key', () => {
    expect(timelineSectionValidations(section()).hasErrors()).toBe(false);
  });

  it('requires the calendar key for the calendar source only', () => {
    expect(timelineSectionValidations(section({}, { name: '' })).hasErrors('name')).toBe(true);
    expect(timelineSectionValidations(section({ source: 'entries' }, { name: '' })).hasErrors('name')).toBe(false);
  });

  it('accepts a legacy section with only orientation', () => {
    const legacy = { ...TIMELINE_SECTION_SHAPE, name: 'cal1', properties: { orientation: 'vertical' } } as unknown as TimelineSection;
    expect(timelineSectionValidations(legacy).hasErrors()).toBe(false);
  });

  it('flags an entry date that is empty or not a full date', () => {
    expect(timelineSectionValidations(entries(entry({ date: '' }))).hasErrors('entries.0.date')).toBe(true);
    expect(timelineSectionValidations(entries(entry({ date: '20251340' }))).hasErrors('entries.0.date')).toBe(true);
    expect(timelineSectionValidations(entries(entry(), entry({ date: '2025' }))).hasErrors('entries.1.date')).toBe(true);
    expect(timelineSectionValidations(entries(entry())).hasErrors()).toBe(false);
  });

  it('caps title, subtitle, text and link', () => {
    const over = (n: number) => 'x'.repeat(n + 1);
    const at = (n: number) => 'x'.repeat(n);
    expect(timelineSectionValidations(entries(entry({ title: over(TIMELINE_TITLE_LENGTH) }))).hasErrors('entries.0.title')).toBe(true);
    expect(timelineSectionValidations(entries(entry({ title: at(TIMELINE_TITLE_LENGTH) }))).hasErrors('entries.0.title')).toBe(false);
    expect(timelineSectionValidations(entries(entry({ subtitle: over(TIMELINE_SUBTITLE_LENGTH) }))).hasErrors('entries.0.subtitle')).toBe(true);
    expect(timelineSectionValidations(entries(entry({ text: over(TIMELINE_TEXT_LENGTH) }))).hasErrors('entries.0.text')).toBe(true);
    expect(timelineSectionValidations(entries(entry({ link: '/' + over(TIMELINE_LINK_LENGTH) }))).hasErrors('entries.0.link')).toBe(true);
  });

  it('checks entry links', () => {
    const v = (link: string) => timelineSectionValidations(entries(entry({ link }))).hasErrors('entries.0.link');
    expect(v('')).toBe(false);
    expect(v('/p/home')).toBe(false);
    expect(v('https://a.ch')).toBe(false);
    expect(v('http://a.ch/x')).toBe(false);
    expect(v('ftp://x')).toBe(true);
    expect(v('//evil.com')).toBe(true);
    expect(v('https://a b')).toBe(true);
    expect(v('home')).toBe(true);
  });

  it('checks override links', () => {
    const o = (link: string) => timelineSectionValidations(section({ eventOverrides: [{ eventKey: 'k', hidden: false, link }] }));
    expect(o('/p/home').hasErrors('eventOverrides.0.link')).toBe(false);
    expect(o('').hasErrors('eventOverrides.0.link')).toBe(false);
    expect(o('ftp://x').hasErrors('eventOverrides.0.link')).toBe(true);
  });

  it('checks colours and sizes', () => {
    expect(timelineSectionValidations(section({ dateStyle: { size: 's', color: ColorIonic.Light } })).hasErrors('dateStyle.color')).toBe(true);
    expect(timelineSectionValidations(section({ titleStyle: { size: 'm', color: ColorIonic.Light } })).hasErrors('titleStyle.color')).toBe(true);
    expect(timelineSectionValidations(section({ axisColor: ColorIonic.Light })).hasErrors('axisColor')).toBe(true);
    expect(timelineSectionValidations(section({ dateStyle: { size: 'xl', color: ColorIonic.Primary } })).hasErrors('dateStyle.size')).toBe(true);
    expect(timelineSectionValidations(section({ titleStyle: { size: 'l', color: ColorIonic.Danger } })).hasErrors()).toBe(false);
  });

  it('checks only the entries of a hand-written Zeitstrahl', () => {
    const stale = section({ source: 'calendar', entries: [entry({ date: '' })] });
    expect(timelineSectionValidations(stale).hasErrors()).toBe(false);
    expect(timelineSectionValidations(section({ source: 'entries', entries: [entry({ date: '' })] })).hasErrors('entries.0.date')).toBe(true);
  });

  it('checks only the overrides of a calendar Zeitstrahl', () => {
    const overrides = [{ eventKey: 'k', hidden: false, link: 'ftp://x' }];
    expect(timelineSectionValidations(section({ source: 'entries', eventOverrides: overrides })).hasErrors()).toBe(false);
    expect(timelineSectionValidations(section({ source: 'calendar', eventOverrides: overrides })).hasErrors('eventOverrides.0.link')).toBe(true);
  });
});
