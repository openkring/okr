import { describe, expect, it } from 'vitest';

import { CategoryItemModel, CategoryListModel, MANUAL_SOURCES, PROSPECT_STAGES, ProspectStage } from '@okr/shared-models';

import { itemLabelKey, buildSourceCategory, buildStageCategory, sourceOptions, stageOptions } from './prospect-categories';

const LABELS: Record<ProspectStage, string> = {
  new: 'Idee', contacted: 'Kontaktiert', demo: 'Demo', trial: 'Trial', customer: 'Kunde', lost: 'Verloren',
};

function cat(names: string[], state = 'active'): CategoryListModel {
  const c = new CategoryListModel('kring');
  c.items = names.map(n => new CategoryItemModel(n, 'x', undefined, state));
  return c;
}

describe('stageOptions', () => {
  it('without a category returns the six stages in default order with fallback labels', () => {
    const o = stageOptions(undefined, LABELS);
    expect(o.map(s => s.key)).toEqual([...PROSPECT_STAGES]);
    expect(o[0].label).toBe('Idee');
    expect(o.every(s => !s.hidden && s.icon && s.color)).toBe(true);
  });

  it('follows the category order and ignores unknown names', () => {
    const o = stageOptions(cat(['lost', 'customer', 'foo', 'trial', 'demo', 'contacted', 'new']), LABELS);
    expect(o.map(s => s.key)).toEqual(['lost', 'customer', 'trial', 'demo', 'contacted', 'new']);
  });

  it('appends a missing key in default order', () => {
    const o = stageOptions(cat(['new', 'contacted', 'demo', 'trial', 'customer']), LABELS);
    expect(o.map(s => s.key)).toEqual([...PROSPECT_STAGES]);
    expect(o[5].label).toBe('Verloren');
  });

  it('a renamed stage shows the tenant label, the others the fallback', () => {
    const o = stageOptions(cat([...PROSPECT_STAGES]), LABELS, (n) => (n === 'new' ? 'Lead' : undefined));
    expect(o[0].label).toBe('Lead');
    expect(o[1].label).toBe('Kontaktiert');
  });

  it('marks an inactive item hidden and keeps the item icon and colour', () => {
    const c = cat(['new', 'contacted', 'demo', 'trial', 'customer', 'lost']);
    c.items[2].state = 'inactive';
    c.items[1].icon = 'star';
    c.items[1].color = 'warning';
    const o = stageOptions(c, LABELS);
    expect(o[2].hidden).toBe(true);
    expect(o[1].icon).toBe('star');
    expect(o[1].color).toBe('warning');
  });
});

describe('sourceOptions', () => {
  it('without a category returns MANUAL_SOURCES with fallback labels', () => {
    const o = sourceOptions(undefined, { website: 'Website', manual: 'Manuell' });
    expect(o.map(s => s.key)).toEqual([...MANUAL_SOURCES]);
    expect(o[0].label).toBe('Website');
    expect(o[1].label).toBe('reference');
  });

  it('a tenant-added source shows its own label; a known key without one shows the fallback label', () => {
    const c = cat(['website', 'messe']);
    const labelOf = (name: string) => (name === 'messe' ? 'Messe' : undefined);
    const o = sourceOptions(c, { website: 'Website' }, labelOf);
    expect(o).toEqual([{ key: 'website', label: 'Website' }, { key: 'messe', label: 'Messe' }]);
  });

  it('an unlabelled tenant-added source shows its key', () => {
    expect(sourceOptions(cat(['messe']), {})[0].label).toBe('messe');
  });

  it('follows the category, including keys of its own, and drops inactive items', () => {
    const c = cat(['cold', 'event', 'website']);
    c.items[2].state = 'inactive';
    expect(sourceOptions(c, { cold: 'Kaltakquise' }).map(s => s.key)).toEqual(['cold', 'event']);
  });
});

describe('default categories', () => {
  it('the stage list has the six keys in order, the source list the five sources', () => {
    expect(buildStageCategory('kring').items.map(i => i.name)).toEqual([...PROSPECT_STAGES]);
    expect(buildSourceCategory('kring').items.map(i => i.name)).toEqual([...MANUAL_SOURCES]);
    expect(buildStageCategory('kring').tenants).toEqual(['kring']);
  });
});

describe('itemLabelKey', () => {
  it('is the category item label key for a translating list, undefined otherwise', () => {
    const c = buildStageCategory('kring');
    expect(itemLabelKey(c, 'new')).toBe('@business/prospect/util.prospect_stage.new.label');
    expect(itemLabelKey(cat(['new']), 'new')).toBeUndefined();
    expect(itemLabelKey(undefined, 'new')).toBeUndefined();
  });
});
