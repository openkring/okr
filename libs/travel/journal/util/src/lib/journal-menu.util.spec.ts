import { describe, expect, it } from 'vitest';
import { footprintMenu, sectionActions, JournalMenuItem, journalListMenu, journalListSheet, journalOverviewMenu } from './journal-menu.util';

const actions = (items: JournalMenuItem[]) => items.map((i) => i.action);

describe('journal menus (spec 1.126 phase 3: write entries follow canWrite)', () => {
  it('list: native author offers new journal and photo sync', () => {
    expect(actions(journalListMenu({ native: true, canWrite: true }))).toEqual(['newJournal', 'photoSync']);
  });

  it('list: browser author offers new journal only', () => {
    expect(actions(journalListMenu({ native: false, canWrite: true }))).toEqual(['newJournal']);
  });

  it('list: without write permission nothing', () => {
    expect(journalListMenu({ native: false, canWrite: false })).toEqual([]);
    expect(journalListMenu({ native: true, canWrite: false })).toEqual([]);
  });

  it('overview: native author order', () => {
    expect(actions(journalOverviewMenu({ native: true, canWrite: true, hasFlyover: true, hasMap3d: false })))
      .toEqual(['flyover', 'newFootprint', 'plan', 'recordTrack', 'photoSync', 'divider', 'offlineMaps', 'photoBook', 'divider', 'editJournal', 'group', 'manageAuthors', 'group', 'manageGuests', 'notifyGuests']);
  });

  it('overview: browser author gets new footprint, no native-only entries', () => {
    expect(actions(journalOverviewMenu({ native: false, canWrite: true, hasFlyover: true, hasMap3d: false })))
      .toEqual(['flyover', 'newFootprint', 'plan', 'photoBook', 'divider', 'editJournal', 'group', 'manageAuthors', 'group', 'manageGuests', 'notifyGuests']);
  });

  it('overview: without write permission flyover and photo book only', () => {
    expect(actions(journalOverviewMenu({ native: false, canWrite: false, hasFlyover: true, hasMap3d: false }))).toEqual(['flyover', 'photoBook']);
    // the native overview keeps its divider between the groups
    expect(actions(journalOverviewMenu({ native: true, canWrite: false, hasFlyover: true, hasMap3d: false }))).toEqual(['flyover', 'divider', 'photoBook']);
  });

  it('overview: the journal, its authors and its guests close the menu of the author, each group under its title', () => {
    const items = journalOverviewMenu({ native: false, canWrite: true, hasFlyover: false, hasMap3d: false });
    expect(items.filter((i) => i.action === 'group')).toEqual([
      { action: 'group', label: 'list_group_authors' }, { action: 'group', label: 'list_group_guests' },
    ]);
    expect(items.find((i) => i.action === 'editJournal')).toMatchObject({ label: 'list_edit' });
  });

  it('overview: no flyover entry without a flyover', () => {
    expect(actions(journalOverviewMenu({ native: false, canWrite: false, hasFlyover: false, hasMap3d: false }))).toEqual(['photoBook']);
  });

  it('overview: the 3D view follows the flyover, and stands alone for a single footprint', () => {
    expect(actions(journalOverviewMenu({ native: false, canWrite: false, hasFlyover: true, hasMap3d: true }))).toEqual(['flyover', 'map3d', 'photoBook']);
    expect(actions(journalOverviewMenu({ native: false, canWrite: false, hasFlyover: false, hasMap3d: true }))).toEqual(['map3d', 'photoBook']);
  });

  it('footprint: author, edit mode off and on, on every device', () => {
    for (const native of [true, false]) {
      const off = footprintMenu({ native, canWrite: true, editMode: false });
      expect(actions(off)).toEqual(['editFootprint', 'setPosition', 'divider', 'toggleEditMode', 'addSection', 'sortSections', 'divider', 'deleteFootprint']);
      expect(off[3]).toMatchObject({ label: 'menu_edit_on' });
      expect(footprintMenu({ native, canWrite: true, editMode: true })[3]).toMatchObject({ label: 'menu_edit_off' });
      expect(off[off.length - 1]).toMatchObject({ destructive: true });
    }
  });

  it('footprint: without write permission no menu', () => {
    expect(footprintMenu({ native: false, canWrite: false, editMode: false })).toEqual([]);
    expect(footprintMenu({ native: true, canWrite: false, editMode: false })).toEqual([]);
  });

  it('section actions follow editability, the same for every type', () => {
    for (const type of ['hero', 'article', 'album', 'video'] as const) {
      expect(sectionActions({ type, editable: true })).toEqual(['section.edit', 'section.delete']);
      expect(sectionActions({ type, editable: false })).toEqual([]);
    }
  });

  it('list sheet groups in spec order', () => {
    expect(journalListSheet()).toEqual([
      { group: 'journal', actions: ['journal.open', 'journal.edit', 'journal.delete'] },
      { group: 'authors', actions: ['journal.authors'] },
      { group: 'guests', actions: ['journal.guests', 'journal.notice'] },
    ]);
  });
});
