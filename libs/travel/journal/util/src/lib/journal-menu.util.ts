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
  | 'editJournal' | 'manageAuthors' | 'manageGuests' | 'notifyGuests';

export type JournalSectionAction = 'section.edit' | 'section.delete';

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
  const work: JournalMenuItem[] = [];
  if (ctx.hasFlyover) work.push({ action: 'flyover', label: 'flyover', icon: 'airplane' });
  if (ctx.hasMap3d) work.push({ action: 'map3d', label: 'map3d', icon: 'mountains' });
  if (ctx.canWrite) work.push({ action: 'newFootprint', label: 'footprints_new', icon: 'add' });
  // the trip plan (1.234): prepared on a laptop before the trip, so every device offers it
  if (ctx.canWrite) work.push({ action: 'plan', label: 'plan_menu', icon: 'map' });
  if (nativeWrite) {
    work.push(
      { action: 'recordTrack', label: 'tracker_record', icon: 'navigate' },
      { action: 'photoSync', label: 'menu_photo_sync', icon: 'sync-circle' },
    );
  }
  const manage: JournalMenuItem[] = [];
  if (nativeWrite) manage.push({ action: 'offlineMaps', label: 'menu_offline_maps', icon: 'map' });
  manage.push({ action: 'photoBook', label: 'menu_photo_book', icon: 'book' });
  // the journal, its authors and its guests: the entries of the journal-row ActionSheet on the list (1.234)
  const journal: JournalMenuItem[] = ctx.canWrite ? [
    { action: 'editJournal', label: 'list_edit', icon: 'edit' },
    { action: 'group', label: 'list_group_authors' },
    { action: 'manageAuthors', label: 'list_manage', icon: 'person-add' },
    { action: 'group', label: 'list_group_guests' },
    { action: 'manageGuests', label: 'list_manage', icon: 'people' },
    { action: 'notifyGuests', label: 'list_notify', icon: 'send' },
  ] : [];
  // the browser lists its few entries without a divider; the journal entries keep theirs
  return ctx.native ? grouped(work, manage, journal) : grouped([...work, ...manage], journal);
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
 * clips are picked inside the section editor, so every type offers the same two actions.
 */
export function sectionActions(ctx: { type: JournalSectionType; editable: boolean }): JournalSectionAction[] {
  return ctx.editable ? ['section.edit', 'section.delete'] : [];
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
