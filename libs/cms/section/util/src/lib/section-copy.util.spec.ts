import { describe, expect, it } from 'vitest';

import { SectionModel } from '@okr/shared-models';

import { copySection } from './section-copy.util';

function makeSection(): SectionModel {
  return {
    okey: 'src-@TID@',
    name: 'Willkommen',
    type: 'accordion',
    tenants: ['system', 'scs'],
    isArchived: true,
    state: 'published',
    roleNeeded: 'member',
    properties: { multiple: false, readonly: false, value: '', items: [{ key: 'inner-1', label: 'A', value: 'a' }] },
  } as unknown as SectionModel;
}

describe('copySection', () => {
  it('copies content under a new key for one tenant', () => {
    const copy = copySection(makeSection(), 'scs', 'abc123', ' (Kopie)');
    expect(copy.okey).toBe('abc123');
    expect(copy.tenants).toEqual(['scs']);
    expect(copy.name).toBe('Willkommen (Kopie)');
    expect(copy.isArchived).toBe(false);
    expect(copy.type).toBe('accordion');
  });

  it('does not mutate the source', () => {
    const src = makeSection();
    const copy = copySection(src, 'scs', 'abc123', ' (Kopie)');
    (copy.properties as { items: { label: string }[] }).items[0].label = 'changed';
    expect(src).toEqual(makeSection());
  });

  it('keeps accordion item keys', () => {
    const copy = copySection(makeSection(), 'scs', 'abc123', ' (Kopie)');
    expect((copy.properties as { items: { key: string }[] }).items[0].key).toBe('inner-1');
  });

  it('keeps state and roleNeeded', () => {
    const copy = copySection(makeSection(), 'scs', 'abc123', ' (Kopie)');
    expect(copy.state).toBe('published');
    expect(copy.roleNeeded).toBe('member');
  });
  it('falls back to the title when the section has no name', () => {
    const copy = copySection({ ...makeSection(), name: '', title: 'Verantwortliche' }, 'scs', 'abc123', ' (Kopie)');
    expect(copy.name).toBe('Verantwortliche (Kopie)');
  });

  it('never starts the name with a space', () => {
    const copy = copySection({ ...makeSection(), name: '', title: '' }, 'scs', 'abc123', ' (Kopie)');
    expect(copy.name).toBe('(Kopie)');
  });
});
