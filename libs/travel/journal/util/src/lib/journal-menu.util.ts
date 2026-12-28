import { JOURNAL_I18N_KEYS } from './journal-i18n';
import { JournalSectionType } from './journal-section.util';

/**
 * The context menus of the journal pages (spec 1.126 §3–§5). Code-defined, not `menuItems` rows: the
 * journal routes run before the app-ready gate and must work offline, where a Firestore menu may be empty.
 * Phase 3: write entries follow `canWrite` on every device; native-only entries also need `native`.
 */
export type JournalMenuAction =
  | 'newJournal' | 'photoSync'
  | 'flyover' | 'map3d' | 'plan' | 'newFootprint' | 'recordTrack' | 'offlineMaps' | 'photoBook'
  | 'toggleEditMode' | 'addSection' | 'sortSections' | 'editFootprint' | 'setPosition' | 'deleteFootprint'
  | 'editJournal' | 'manageAuthors' | 'manageGuests' | 'guestAccess' | 'notifyGuests';

export type JournalSectionAction = 'section.edit' | 'section.move' | 'section.delete';

export type JournalMenuItem =
  | { action: JournalMenuAction; label: keyof typeof JOURNAL_I18N_KEYS; icon: string; destructive?: boolean }
  | { action: 'divider' }
  /** a group's title, not tappable (as the journal-row ActionSheet groups its entries) */
  | { action: 'group'; label: keyof typeof JOURNAL_I18N_KEYS };

const DIVIDER: JournalMenuItem = { action: 'divider' };

/** Joins groups with a divider between non-empty ones. */
function grouped(...groups: JournalMenuItem[][]): JournalMenuItem[] {
  return groups.filter((g) => g.length > 0).flatMap((g, i) => (i === 0 ? g : [DIVIDER, ...g]));
}

export function journalListMenu(ctx: { native: boolean; canWrite: boolean }): JournalMenuItem[] {
  if (!ctx.canWrite) return [];
  const items: JournalMenuItem[] = [{ action: 'newJournal', label: 'menu_new_journal', icon: 'add' }];
  if (ctx.native) items.push({ action: 'photoSync', label: 'menu_photo_sync', icon: 'sync-circle' });
  return items;
}

export function journalOverviewMenu(ctx: { native: boolean; canWrite: boolean; hasFlyover: boolean; hasMap3d: boolean }): JournalMenuItem[] {
  const nativeWrite = ctx.native && ctx.canWrite;
  // 1. writing on the trip: a new footprint (on a phone also the track and the photo sync)
  const write: JournalMenuItem[] = [];
  if (ctx.canWrite) write.push({ action: 'newFootprint', label: 'footprints_new', icon: 'add' });
  if (nativeWrite) {
    write.push(
      { action: 'recordTrack', label: 'tracker_record', icon: 'navigate' },
      { action: 'photoSync', label: 'menu_photo_sync', icon: 'sync-circle' },
    );
  }
  // 2. the journal itself, its plan (prepared on a laptop, so every device), its authors and its guests (1.234)
  const journal: JournalMenuItem[] = ctx.canWrite ? [
    { action: 'editJournal', label: 'menu_configure_journal', icon: 'settings' },
    { action: 'plan', label: 'plan_menu', icon: 'map' },
    { action: 'group', label: 'list_group_authors' },
    { action: 'manageAuthors', label: 'list_manage', icon: 'person-add' },
    { action: 'group', label: 'list_group_guests' },
    { action: 'manageGuests', label: 'list_manage', icon: 'people' },
    { action: 'guestAccess', label: 'access_menu', icon: 'eye-on' },
    { action: 'notifyGuests', label: 'list_notify', icon: 'send' },
  ] : [];
  // 3. looking at the trip: flyover, 3D, photo book (on a phone also the offline maps)
  const view: JournalMenuItem[] = [];
  if (ctx.hasFlyover) view.push({ action: 'flyover', label: 'flyover', icon: 'airplane' });
  if (ctx.hasMap3d) view.push({ action: 'map3d', label: 'map3d', icon: 'mountains' });
  if (nativeWrite) view.push({ action: 'offlineMaps', label: 'menu_offline_maps', icon: 'map' });
  view.push({ action: 'photoBook', label: 'menu_photo_book', icon: 'book' });
  return grouped(write, journal, view);
}

export function footprintMenu(ctx: { native: boolean; canWrite: boolean; editMode: boolean }): JournalMenuItem[] {
  if (!ctx.canWrite) return [];
  // «Footprint konfigurieren» first (1.234), then the sections, then the delete
  return grouped(
    [{ action: 'editFootprint', label: 'menu_edit_footprint', icon: 'settings' }, { action: 'setPosition', label: 'menu_set_position', icon: 'navigate' }],
    [
      { action: 'toggleEditMode', label: ctx.editMode ? 'menu_edit_off' : 'menu_edit_on', icon: 'edit' },
      { action: 'addSection', label: 'menu_add_section', icon: 'add' },
      { action: 'sortSections', label: 'menu_sort_sections', icon: 'sync-circle' },
    ],
    [{ action: 'deleteFootprint', label: 'menu_delete_footprint', icon: 'trash', destructive: true }],
  );
}

/**
 * The section ActionSheet's actions; every author may edit every section, `editable` = `canWrite`. Photos and
 * clips are picked inside the section editor, so every type offers the same actions.
 */
export function sectionActions(ctx: { type: JournalSectionType; editable: boolean }): JournalSectionAction[] {
  return ctx.editable ? ['section.edit', 'section.move', 'section.delete'] : [];
}

export type JournalListAction = 'journal.open' | 'journal.edit' | 'journal.delete' | 'journal.authors' | 'journal.guests' | 'journal.notice';

/** The author's journal-row ActionSheet, grouped as spec 1.154 §8: journal, authors, guests. A non-author's tap opens the journal directly. */
export function journalListSheet(): { group: 'journal' | 'authors' | 'guests'; actions: JournalListAction[] }[] {
  return [
    { group: 'journal', actions: ['journal.open', 'journal.edit', 'journal.delete'] },
    { group: 'authors', actions: ['journal.authors'] },
    { group: 'guests', actions: ['journal.guests', 'journal.notice'] },
  ];
}
