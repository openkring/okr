import { describe, expect, it } from 'vitest';
import { footprintMenu, sectionActions, JournalMenuItem, journalListMenu, journalListSheet, journalOverviewMenu } from './journal-menu.util';
import { JOURNAL_SECTION_TYPES } from './journal-section.util';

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

  it('overview: native author order (1.234: write, journal, view)', () => {
    expect(actions(journalOverviewMenu({ native: true, canWrite: true, hasFlyover: true, hasMap3d: true })))
      .toEqual(['newFootprint', 'recordTrack', 'photoSync', 'divider', 'editJournal', 'plan', 'group', 'manageAuthors', 'group', 'manageGuests', 'guestAccess', 'notifyGuests',
        'divider', 'flyover', 'map3d', 'offlineMaps', 'photoBook']);
  });

  it('overview: browser author gets the same groups without native-only entries', () => {
    expect(actions(journalOverviewMenu({ native: false, canWrite: true, hasFlyover: true, hasMap3d: true })))
      .toEqual(['newFootprint', 'divider', 'editJournal', 'plan', 'group', 'manageAuthors', 'group', 'manageGuests', 'guestAccess', 'notifyGuests',
        'divider', 'flyover', 'map3d', 'photoBook']);
  });

  it('overview: without write permission flyover and photo book only, no divider', () => {
    for (const native of [true, false]) {
      expect(actions(journalOverviewMenu({ native, canWrite: false, hasFlyover: true, hasMap3d: false }))).toEqual(['flyover', 'photoBook']);
    }
  });

  it('overview: authors and guests each under their title; the journal entry says «konfigurieren»', () => {
    const items = journalOverviewMenu({ native: false, canWrite: true, hasFlyover: false, hasMap3d: false });
    expect(items.filter((i) => i.action === 'group')).toEqual([
      { action: 'group', label: 'list_group_authors' }, { action: 'group', label: 'list_group_guests' },
    ]);
    expect(items.find((i) => i.action === 'editJournal')).toMatchObject({ label: 'menu_configure_journal' });
  });

  it('overview: «Zugriffe» follows «Gäste verwalten», for authors only', () => {
    const items = journalOverviewMenu({ native: false, canWrite: true, hasFlyover: false, hasMap3d: false });
    expect(items[actions(items).indexOf('manageGuests') + 1]).toEqual({ action: 'guestAccess', label: 'access_menu', icon: 'eye-on' });
    expect(actions(journalOverviewMenu({ native: false, canWrite: false, hasFlyover: false, hasMap3d: false }))).not.toContain('guestAccess');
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
    for (const type of JOURNAL_SECTION_TYPES) {
      expect(sectionActions({ type, editable: true })).toEqual(['section.edit', 'section.move', 'section.delete']);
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
