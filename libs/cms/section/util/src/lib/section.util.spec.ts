import { describe, expect, it } from 'vitest';
import { AccordionSection, ButtonAction, ButtonSection, ColorIonic, SECTION_TYPES, SectionType, WeatherSection, LearningSection, EnergySection, CounterSection, COUNTER_CONFIG_SHAPE, FooterSection, FOOTER_CONFIG_SHAPE, JOURNAL_TRACK_CONFIG_SHAPE, JournalTrackSection, MarketplaceSection, UhuLibrarySection, FilesSection, ViewPosition } from '@okr/shared-models';

import { createSection, narrowSection } from './section.util';

const tenantId = 'tenant-1';

describe('createSection', () => {
  it('creates a section of the requested type with the tenant applied', () => {
    const section = createSection('cal', tenantId);
    expect(section.type).toBe('cal');
    expect(section.tenants).toEqual([tenantId]);
  });

  it('applies the default color, role and a computed index', () => {
    const section = createSection('iframe', tenantId);
    expect(section.color).toBe(ColorIonic.Primary);
    expect(section.roleNeeded).toBe('contentAdmin');
    expect(typeof section.index).toBe('string');
  });

  it('sets type-specific defaults for a button section', () => {
    const section = createSection('button', tenantId) as ButtonSection;
    expect(section.properties.action.type).toBe(ButtonAction.Download);
    expect(section.properties.style.label).toBe('');
    expect(section.properties.icon.name).toBe('filetypes:pdf');
    expect(section.content.position).toBe(ViewPosition.Left);
    expect(section.content.htmlContent).toContain('Klicke auf das pdf Icon');
  });

  it('a new button leaves the shared shapes alone', () => {
    const first = createSection('button', tenantId) as ButtonSection;
    first.properties.action.url = 'changed';
    first.content.position = ViewPosition.Right;
    const second = createSection('button', tenantId) as ButtonSection;
    expect(second.properties.action.url).toBe('');
    expect(second.content.position).toBe(ViewPosition.Left);
  });

  it('creates member-age, member-cat and rag sections (with defaults)', () => {
    expect(createSection('member-age', tenantId).type).toBe('member-age');
    expect(createSection('member-cat', tenantId).type).toBe('member-cat');
    const rag = createSection('rag', tenantId);
    expect(rag.type).toBe('rag');
    expect((rag.properties as { model: string }).model).toBeTruthy(); // default RagConfig
  });

  it('throws for an unknown section type', () => {
    expect(() => createSection('not-a-type' as never, tenantId)).toThrow();
  });
});

describe('narrowSection', () => {
  it('returns the section for a known type', () => {
    const section = createSection('cal', tenantId);
    expect(narrowSection(section)).toBe(section);
  });

  it('returns undefined for an unknown type', () => {
    expect(narrowSection({ type: 'totally-unknown' })).toBeUndefined();
  });

  it('returns undefined for the removed links type (§7 regression)', () => {
    expect(narrowSection({ type: 'links' })).toBeUndefined();
  });

  // `files` was a stub removed with `links` (2026-05 cms-improvements §7, no stored data). Spec 1.189 gives
  // the name to the file view; a live query on 2026-12-01 found no section of either old type.
  it('narrows the file view type of spec 1.189', () => {
    expect(narrowSection({ type: 'files' })).toEqual({ type: 'files' });
  });
});

describe('createSection — learning', () => {
  it('seeds the learning config without sharing the shape arrays', () => {
    const a = createSection('learning', tenantId) as LearningSection;
    const b = createSection('learning', tenantId) as LearningSection;
    expect(a.properties).toEqual({ folder: '', topics: '', curators: [], defaultTab: 'videos' });
    a.properties.curators.push({ tag: 'x', personKeys: [] });
    expect(b.properties.curators).toEqual([]);
  });
});

describe('createSection — completeness over every SectionType', () => {
  // `weather` shipped with a dispatcher branch, a vest suite and a configuration form but NO
  // factory case, so "Section hinzufügen" died with `unknown section type 'weather'` — every
  // other wiring point looked done. This iterates the type list instead of naming types by
  // hand, which is the only version of this test that can catch the next one.
  //
  // WITHOUT_FACTORY are the types that predate weather and still have no case. They are
  // listed, not fixed: each needs its own shape and default, which is not this change's job.
  // Removing one from the list is how you retire it.
  const WITHOUT_FACTORY: SectionType[] = [
    'emergency', 'orgchart',
  ];

  const creatable = SECTION_TYPES.filter((t) => !WITHOUT_FACTORY.includes(t));

  it.each(creatable)('creates a %s section', (type) => {
    const section = createSection(type, tenantId);
    expect(section.type).toBe(type);
    expect(section.tenants).toEqual([tenantId]);
  });

  it('keeps the gap list honest — a listed type really does still throw', () => {
    // If one of these starts working, the entry is stale and belongs in `creatable`.
    for (const type of WITHOUT_FACTORY) {
      expect(() => createSection(type, tenantId), type).toThrow();
    }
  });

  it('gives every accordion its own items array', () => {
    const a = createSection('accordion', tenantId) as AccordionSection;
    const b = createSection('accordion', tenantId) as AccordionSection;
    a.properties.items.push({ key: 'x', label: 'x' } as never);
    expect(b.properties.items).toEqual([]);
  });

  it('never shares a mutable property object between two sections', () => {
    // The shapes are module-level constants: a bare spread hands every new section the SAME
    // nested objects. `locationKeys` is an array, so this bites hardest on weather.
    const a = createSection('weather', tenantId) as WeatherSection;
    const b = createSection('weather', tenantId) as WeatherSection;
    expect(a.properties).not.toBe(b.properties);
    a.properties.locationKeys?.push('loc1');
    expect(b.properties.locationKeys).toEqual([]);
  });
});

describe('createSection — energy', () => {
  it('gives every energy section its own compareKeys array', () => {
    const a = createSection('energy', tenantId) as EnergySection;
    const b = createSection('energy', tenantId) as EnergySection;
    expect(a.properties).not.toBe(b.properties);
    expect(a.properties.compareKeys).not.toBe(b.properties.compareKeys);
    a.properties.compareKeys.push('loc1');
    expect(b.properties.compareKeys).toEqual([]);
  });

  it('seeds both config keys, because section saves merge', () => {
    const section = createSection('energy', tenantId) as EnergySection;
    expect(section.properties).toEqual({ locationKey: '', compareKeys: [] });
  });
});

describe('createSection — footer', () => {
  it('gives every footer section its own columns and item arrays', () => {
    const a = createSection('footer', tenantId) as FooterSection;
    const b = createSection('footer', tenantId) as FooterSection;
    expect(a.properties.columns).not.toBe(b.properties.columns);
    expect(a.properties.columns[0].items).not.toBe(a.properties.columns[1].items);
    expect(a.properties.columns[0].items).not.toBe(FOOTER_CONFIG_SHAPE.columns[0].items);
    expect(a.properties).toEqual(FOOTER_CONFIG_SHAPE);
  });
});

describe('createSection — journal track', () => {
  it('starts without a track and never shares the track reference between two sections', () => {
    const a = createSection('track', tenantId) as JournalTrackSection;
    const b = createSection('track', tenantId) as JournalTrackSection;
    expect(a.properties).toEqual({ track: { trackKey: '' } });
    expect(a.properties.track).not.toBe(b.properties.track);
    expect(a.properties.track).not.toBe(JOURNAL_TRACK_CONFIG_SHAPE.track);
  });
});

describe('createSection — counter', () => {
  it('gives every counter section its own properties, seeded with every config key', () => {
    const a = createSection('counter', tenantId) as CounterSection;
    const b = createSection('counter', tenantId) as CounterSection;
    expect(a.properties).not.toBe(b.properties);
    expect(a.properties).toEqual(COUNTER_CONFIG_SHAPE);
  });
});

describe('narrowSection — completeness over every SectionType', () => {
  // A type missing here narrows to `undefined`, and section.store's save path skips silently
  // on undefined: the editor saves, nothing happens, nothing is logged. So an omission here
  // is worse than the createSection one, which at least threw.
  //
  // WITHOUT_NARROW documents the types that predate weather and still return undefined.
  const WITHOUT_NARROW: SectionType[] = [
    'emergency', 'orgchart',
  ];

  const narrowable = SECTION_TYPES.filter((t) => !WITHOUT_NARROW.includes(t));

  it.each(narrowable)('narrows a %s section instead of dropping it', (type) => {
    expect(narrowSection({ type, okey: 'k', name: 'n' })).toBeDefined();
  });

  it('keeps the gap list honest', () => {
    for (const type of WITHOUT_NARROW) {
      expect(narrowSection({ type, okey: 'k', name: 'n' }), type).toBeUndefined();
    }
  });
});

describe('createSection — marketplace', () => {
  it('starts with six listings as a grid and the «Neues Inserat» button', () => {
    const section = createSection('marketplace', tenantId) as MarketplaceSection;
    expect(section.type).toBe('marketplace');
    expect(section.properties).toEqual({ boardKey: '', categoryKey: '', maxItems: 6, view: 'grid', showNewButton: true });
  });

  it('never shares the property object between two sections', () => {
    const a = createSection('marketplace', tenantId) as MarketplaceSection;
    const b = createSection('marketplace', tenantId) as MarketplaceSection;
    expect(a.properties).not.toBe(b.properties);
  });
});

describe('createSection — files', () => {
  it('starts at the virtual root as a list, with the filter bar and no preset filters', () => {
    const section = createSection('files', tenantId) as FilesSection;
    expect(section.type).toBe('files');
    expect(section.properties).toEqual({
      folder: 'root', lockToFolder: false, recursive: false, types: [], tags: '', namePattern: '', mime: [],
      view: 'list', sort: 'title', sortAsc: true, showFilterBar: true,
    });
  });

  it('never shares the property object or its arrays between two sections', () => {
    const a = createSection('files', tenantId) as FilesSection;
    const b = createSection('files', tenantId) as FilesSection;
    expect(a.properties).not.toBe(b.properties);
    expect(a.properties.types).not.toBe(b.properties.types);
    expect(a.properties.mime).not.toBe(b.properties.mime);
  });
});

describe('createSection — uhu-library', () => {
  it('starts with every topic, newest first, six entries', () => {
    const section = createSection('uhu-library', tenantId) as UhuLibrarySection;
    expect(section.type).toBe('uhu-library');
    expect(section.properties).toEqual({ topicKeys: [], sort: 'newest', max: 6 });
  });

  it('never shares the property object or its topic list between two sections', () => {
    const a = createSection('uhu-library', tenantId) as UhuLibrarySection;
    const b = createSection('uhu-library', tenantId) as UhuLibrarySection;
    expect(a.properties).not.toBe(b.properties);
    expect(a.properties.topicKeys).not.toBe(b.properties.topicKeys);
  });
});
