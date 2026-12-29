import {
  CategoryListModel, DbQuery, DrawingModel, effectiveEditRole, RoleName, Roles, UserModel, WhiteboardItem, WhiteboardItemKind, WhiteboardModel,
} from '@okr/shared-models';
import { addIndexElement, getSystemQuery, isType } from '@okr/shared-util-core';
import { canEditDrawing, canViewDrawing, drawingSvgPath } from '@okr/instruments-vectordraw-util';

import { WhiteboardTemplate } from './whiteboard-template.model';
import { getWhiteboardTemplate } from './whiteboard-templates';

/*-------------------------- default item sizes --------------------------------*/

/** Assumed size of a new note (canvas units), used to place it; the note itself is sized to its content. */
/** the fill of a note without a colour of its own */
export const DEFAULT_NOTE_COLOR = '#ffeb3b';
export const DEFAULT_NOTE_WIDTH = 160;
export const DEFAULT_NOTE_HEIGHT = 120;
/** Assumed size of a new label, used to place it — a wide, short text line. */
export const DEFAULT_LABEL_WIDTH = 220;
export const DEFAULT_LABEL_HEIGHT = 44;
/** Default drawing footprint — 16:9 like a new drawing (1600 × 900). */
export const DEFAULT_DRAWING_WIDTH = 320;
export const DEFAULT_DRAWING_HEIGHT = 180;
/** An icon is square, new and after every resize. */
export const DEFAULT_ICON_SIZE = 64;
export const MIN_ICON_SIZE = 40;

/** The smallest size an item can be resized to: still readable, and its handle can still be grabbed. */
export const MIN_ITEM_WIDTH = 60;
export const MIN_ITEM_HEIGHT = 32;

/** The size a new item of this kind is placed with (a drawing and an icon also keep it as their size). */
export function itemFootprint(kind: WhiteboardItemKind): { w: number; h: number } {
  switch (kind) {
    case 'label': return { w: DEFAULT_LABEL_WIDTH, h: DEFAULT_LABEL_HEIGHT };
    case 'drawing': return { w: DEFAULT_DRAWING_WIDTH, h: DEFAULT_DRAWING_HEIGHT };
    case 'icon': return { w: DEFAULT_ICON_SIZE, h: DEFAULT_ICON_SIZE };
    default: return { w: DEFAULT_NOTE_WIDTH, h: DEFAULT_NOTE_HEIGHT };
  }
}

/**
 * Whether the canvas sizes the item to its content: no size of its own (w/h 0). Notes and labels from before
 * 2026-12-29 were stored with the fixed default size and could not be resized, so that size counts as none too.
 */
export function isAutoSized(item: WhiteboardItem): boolean {
  if (item.kind === 'drawing' || item.kind === 'icon') return false;
  const { w, h } = itemFootprint(item.kind);
  return !item.w || !item.h || (item.w === w && item.h === h);
}

/** The link an item offers on the canvas: a web address or a page of the app; '' for none (a drawing has no link). */
export function getItemLink(item: WhiteboardItem): string {
  const url = item.url ?? '';
  return item.kind !== 'drawing' && (url.startsWith('https://') || url.startsWith('/')) ? url : '';
}

/*-------------------------- type guard --------------------------------*/

export function isWhiteboard(whiteboard: unknown, tenantId: string): whiteboard is WhiteboardModel {
  return isType(whiteboard, new WhiteboardModel(tenantId));
}

/*-------------------------- factories --------------------------------*/

/**
 * A new whiteboard for the tenant, optionally seeded from a template. The template's `defaultItems`
 * are cloned in with fresh keys so two boards from the same template never share item ids.
 */
export function createWhiteboard(tenantId: string, name = '', templateKey = ''): WhiteboardModel {
  const whiteboard = new WhiteboardModel(tenantId);
  whiteboard.name = name;
  whiteboard.templateKey = templateKey;
  const template = getWhiteboardTemplate(templateKey);
  whiteboard.items = template.defaultItems.map(item => ({ ...item, key: crypto.randomUUID() }));
  return whiteboard;
}

/**
 * A new canvas item of the given kind at (x, y). A drawing or icon gets its default size, a note or label is sized to its content.
 * @param drawingKey the drawing a `drawing` item shows; ignored for the other kinds
 * @param noteColor the fill of a new note, '' = `DEFAULT_NOTE_COLOR`; ignored for the other kinds
 * @param icon the name of the icon an `icon` item shows (`filetypes:pdf`); ignored for the other kinds
 */
export function createItem(kind: WhiteboardItemKind, x: number, y: number, text = '', drawingKey = '', noteColor = '', icon = ''): WhiteboardItem {
  const { w, h } = kind === 'drawing' || kind === 'icon' ? itemFootprint(kind) : { w: 0, h: 0 };
  const item: WhiteboardItem = { key: crypto.randomUUID(), kind, text, description: '', url: '', x, y, w, h, color: kind === 'sticker' ? noteColor : '', ownerKey: '' };
  if (kind === 'drawing') item.drawingKey = drawingKey;
  if (kind === 'icon') item.icon = icon;
  return item;
}

/** A new note at (x, y). */
export function createNote(x: number, y: number, text = ''): WhiteboardItem {
  return createItem('sticker', x, y, text);
}

/** A new free-text label at (x, y). */
export function createLabel(x: number, y: number, text = ''): WhiteboardItem {
  return createItem('label', x, y, text);
}

/*-------------------------- geometry / zone hit-test --------------------------------*/

/** The centre point of an item (used for zone hit-testing). */
export function itemCenter(item: WhiteboardItem): { x: number; y: number } {
  return { x: item.x + item.w / 2, y: item.y + item.h / 2 };
}

/**
 * The id of the template zone containing point (x, y), or `''` if none. First match wins, so zones
 * should not overlap. This is the whole of "which quadrant is this note in" — a move recomputes
 * it for free, no persisted zone field (spec "Zone-Zuordnung … ergibt sich aus seiner Position").
 */
export function zoneAtPoint(template: WhiteboardTemplate, x: number, y: number): string {
  const zone = template.zones.find(z => x >= z.x && x < z.x + z.w && y >= z.y && y < z.y + z.h);
  return zone?.id ?? '';
}

/** The zone an item currently sits in (by its centre), or `''`. */
export function zoneOfItem(template: WhiteboardTemplate, item: WhiteboardItem): string {
  const center = itemCenter(item);
  return zoneAtPoint(template, center.x, center.y);
}

/**
 * Clamp an item's top-left so the item stays fully inside the template's canvas. Returns a new
 * `{ x, y }`; callers apply it on drag-end before persisting.
 */
export function clampToCanvas(template: WhiteboardTemplate, item: WhiteboardItem): { x: number; y: number } {
  const maxX = Math.max(0, template.width - item.w);
  const maxY = Math.max(0, template.height - item.h);
  return {
    x: Math.min(Math.max(0, item.x), maxX),
    y: Math.min(Math.max(0, item.y), maxY),
  };
}

/**
 * The size of an item resized to (w, h) from its bottom-right corner: whole canvas units, never below
 * the minimum and never past the canvas edge. The top-left corner stays where it is.
 * A drawing keeps its proportions (its image fills the width), so its height follows from `w`; an icon stays square.
 */
export function clampItemSize(template: WhiteboardTemplate, item: WhiteboardItem, w: number, h: number): { w: number; h: number } {
  const maxW = template.width - item.x;
  const maxH = template.height - item.y;
  if (item.kind === 'icon') {
    const size = Math.max(MIN_ICON_SIZE, Math.round(Math.min(Math.max(w, h), maxW, maxH)));
    return { w: size, h: size };
  }
  if (item.kind === 'drawing' && item.w > 0 && item.h > 0) {
    const ratio = item.h / item.w;
    const width = Math.max(MIN_ITEM_WIDTH, MIN_ITEM_HEIGHT / ratio, Math.min(w, maxW, maxH / ratio));
    return { w: Math.round(width), h: Math.round(width * ratio) };
  }
  return {
    w: Math.max(MIN_ITEM_WIDTH, Math.round(Math.min(w, maxW))),
    h: Math.max(MIN_ITEM_HEIGHT, Math.round(Math.min(h, maxH))),
  };
}

/*-------------------------- search index --------------------------------*/

/** Build the search index for a whiteboard from its name and item texts. */
export function getWhiteboardIndex(whiteboard: WhiteboardModel): string {
  let index = '';
  index = addIndexElement(index, 'n', whiteboard.name);
  const texts = whiteboard.items.map(item => item.text).filter(text => text.length > 0).join(' ');
  if (texts.length > 0) {
    index = addIndexElement(index, 'it', texts);
  }
  return index;
}

/** Human-readable explanation of the index structure (for GUI info boxes). */
export function getWhiteboardIndexInfo(): string {
  return 'n:name, it:itemTexts';
}

/*-------------------------- board rights (spec 1.239 §4.3) --------------------------------*/
// Mirrors `match /whiteboards/{id}` in firestore.rules exactly (roleCovered, pubRole, roleOk, cm, boardOwn,
// boardEdit, boardSeen). The rules decide; these helpers only keep the UI from offering what they deny.

/** The roles `roleCovered` in the rules knows; any other name (e.g. uhuModerator) never passes. */
const RULE_ROLES: readonly RoleName[] = ['registered', 'privileged', 'memberAdmin', 'contentAdmin', 'resourceAdmin', 'eventAdmin',
  'treasurer', 'admin', 'groupAdmin', 'kiosk', 'tripAdmin', 'auditor', 'tester'];
/** Roles that make `registered` pass (`registeredCovered`). */
const REGISTERED_COVERING: readonly (keyof Roles)[] = ['privileged', 'contentAdmin', 'resourceAdmin', 'eventAdmin', 'memberAdmin',
  'treasurer', 'kiosk', 'tripAdmin'];
/** The public spellings (`pubRole`): on a board they mean «every signed-in user» (a board is never open to visitors). */
const PUBLIC_ROLES: readonly string[] = ['public', 'none', 'anonymous'];

/** `roleCovered(roles, role)` of the rules. */
function roleCovered(roles: Roles | undefined, role: string): boolean {
  if (!roles || !RULE_ROLES.includes(role as RoleName)) return false;
  const r = roles as Record<string, boolean | undefined>;
  return r[role] === true || roles.admin === true
    || (role === 'registered' && REGISTERED_COVERING.some(c => roles[c] === true))
    || (role === 'kiosk' && roles.tripAdmin === true);
}

/** `roleOk(roles, r)` of the rules: a public role needs a signed-in user, '' never passes. */
function boardRoleOk(roles: Roles | undefined, role: string | undefined): boolean {
  if (!role) return false;
  return roleCovered(roles, PUBLIC_ROLES.includes(role) ? 'registered' : role);
}

/** `cm(roles)` of the rules: contentAdmin or privileged (admin covers both). */
export function isBoardContentManager(roles: Roles | undefined): boolean {
  return roleCovered(roles, 'contentAdmin') || roleCovered(roles, 'privileged');
}

/** `boardOwn` of the rules: a content manager, or the author (an empty personKey never matches). */
function boardOwn(board: WhiteboardModel, personKey: string | undefined, roles: Roles | undefined): boolean {
  return isBoardContentManager(roles) || (!!personKey && board.author?.key === personKey);
}

/**
 * Whether the user may change the board (items, name, rights): its `editRoleNeeded` when set — then for content
 * managers too —, else the author or a content manager (`boardEdit`). Absent fields = the behaviour before 1.239.
 */
export function canEditBoard(board: WhiteboardModel, personKey: string | undefined, roles: Roles | undefined): boolean {
  return board.editRoleNeeded ? boardRoleOk(roles, board.editRoleNeeded) : boardOwn(board, personKey, roles);
}

/**
 * Whether the user may see the board (`boardSeen`): author, content manager or edit right, or its `visibility`
 * or `roleNeeded` (either one widens; a public value means every signed-in user, '' opens nothing).
 */
export function canSeeBoard(board: WhiteboardModel, personKey: string | undefined, roles: Roles | undefined): boolean {
  return boardOwn(board, personKey, roles) || canEditBoard(board, personKey, roles)
    || boardRoleOk(roles, board.visibility) || boardRoleOk(roles, board.roleNeeded);
}

/** Every value of `visibility` / `roleNeeded` / `editRoleNeeded` the user passes (`roleOk`); [] signed out. */
export function boardRoleValues(roles: Roles | undefined): string[] {
  const values: string[] = RULE_ROLES.filter(role => roleCovered(roles, role));
  if (values.includes('registered')) values.push(...PUBLIC_ROLES);
  return values;
}

/** The role fields of a whiteboard that open it, one list query each. */
const BOARD_ROLE_FIELDS: readonly string[] = ['visibility', 'roleNeeded', 'editRoleNeeded'];

/**
 * The queries that list the boards the user may see. Firestore rules are not filters: one query the rule cannot
 * prove for every document is denied as a whole. A content manager may read every board of the tenant, so he keeps
 * the tenant query. Everybody else gets one query per branch of `boardSeen` (author, visibility, roleNeeded,
 * editRoleNeeded), each provable on its own; `mergeBoards` joins the answers. At most 4 + 3 role values × 2 tenants
 * stay below Firestore's 30 disjunctions (a non-content-manager passes at most 13 values).
 * @param roleFields the role fields the model has; `instruments` share the board rule but only have `visibility`
 */
export function boardListQueries(
  tenantId: string, personKey: string | undefined, roles: Roles | undefined, roleFields = BOARD_ROLE_FIELDS,
): DbQuery[][] {
  const base = getSystemQuery(tenantId);
  if (isBoardContentManager(roles)) return [base];
  const queries: DbQuery[][] = [];
  if (personKey) queries.push([...base, { key: 'author.key', operator: '==', value: personKey }]);
  const values = boardRoleValues(roles);
  if (values.length > 0) {
    for (const field of roleFields) {
      queries.push([...base, { key: field, operator: 'in', value: values }]);
    }
  }
  return queries;
}

/** The answers of `boardListQueries` as one list: each board once (by okey), sorted by name. */
export function mergeBoards<T extends { okey: string; name: string }>(lists: readonly T[][]): T[] {
  const byKey = new Map<string, T>();
  for (const list of lists) for (const board of list) byKey.set(board.okey, board);
  return [...byKey.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The `roles` category reduced to what the user may give a board (spec 1.239 R5): only roles he holds; a public
 * one only for a content manager and only as `view` (editing needs a login). `keep` (the board's value now) always
 * stays, so an existing board still shows its role. Returns a copy; undefined stays undefined.
 */
export function boardRoleOptions(
  roles: CategoryListModel | undefined, kind: 'view' | 'edit', currentUser: UserModel | undefined, keep?: string,
): CategoryListModel | undefined {
  if (!roles) return undefined;
  const mayAssign = (name: string): boolean => {
    if (!currentUser) return false;
    if (PUBLIC_ROLES.includes(name)) return kind === 'view' && isBoardContentManager(currentUser.roles);
    return roleCovered(currentUser.roles, name);
  };
  return { ...roles, items: roles.items.filter(item => item.name === keep || mayAssign(item.name)) };
}

/**
 * The rights a drawing created on this board takes over (spec 1.239 §8.2, ruling R22). The view role never widens
 * what the board allows: the board's `roleNeeded` when set and not public; a public one becomes 'registered' (making
 * a drawing public stays an explicit content-manager act, R5); without `roleNeeded` the board's `visibility` when it
 * is a non-public role, else 'contentAdmin' (the board is then only for its author and the content managers).
 * The edit role is the board's `editRoleNeeded`, else the drawing default. '' counts as absent.
 */
export function boardDrawingInherit(board: WhiteboardModel): { roleNeeded: RoleName; editRoleNeeded: RoleName } {
  const editRoleNeeded = board.editRoleNeeded || effectiveEditRole({});
  if (board.roleNeeded) {
    return { roleNeeded: PUBLIC_ROLES.includes(board.roleNeeded) ? 'registered' : board.roleNeeded, editRoleNeeded };
  }
  const visibility = board.visibility ?? '';
  const roleNeeded = visibility && !PUBLIC_ROLES.includes(visibility) ? visibility as RoleName : 'contentAdmin';
  return { roleNeeded, editRoleNeeded };
}

/**
 * The edit role a board gets when its own rights are turned on (ruling R22): 'contentAdmin' when the user may give
 * it, else '' — the board stays with its author and the content managers. A wider role is always an explicit choice.
 */
export function defaultBoardEditRole(editRoles: CategoryListModel | undefined): RoleName {
  return (editRoles?.items.some(item => item.name === 'contentAdmin') ? 'contentAdmin' : '') as RoleName;
}

/*-------------------------- drawing items --------------------------------*/

/** What a drawing item shows: nothing yet, the «not available» note (also for a drawing the user may not see, so its name never shows), an empty drawing, or its SVG. */
export type WhiteboardDrawingState = 'loading' | 'missing' | 'empty' | 'ready';

export interface WhiteboardDrawingView {
  state: WhiteboardDrawingState;
  svgUrl: string;     // imgix URL of the current version's SVG; '' unless ready
  documentKey?: string;   // the current version's document (ready only): the viewer shows its offline copy when stored
  svgPath?: string;       // storage path of that version's SVG (ready only): the offline copy must come from it
  canEdit: boolean;   // the drawing editor may be opened: board edit right AND the drawing's own edit role
}

/**
 * The view of one drawing item.
 * @param drawing the drawing doc; undefined when absent or the read was denied
 * @param loaded the read answered (else 'loading')
 * The SVG path follows from the drawing alone (`drawingSvgPath`, `updatedAt` = save time of the current version):
 * no version record (docs/) is read, which members may not be allowed to.
 */
export function whiteboardDrawingView(
  drawing: DrawingModel | undefined, loaded: boolean,
  opts: { boardEditable: boolean; currentUser: UserModel | undefined; imgixBaseUrl: string; tenantId: string },
): WhiteboardDrawingView {
  if (!loaded) return { state: 'loading', svgUrl: '', canEdit: false };
  const canView = !!drawing && !drawing.isArchived && canViewDrawing(drawing, opts.currentUser);
  if (!drawing || !canView) return { state: 'missing', svgUrl: '', canEdit: false };
  const canEdit = opts.boardEditable && canEditDrawing(drawing, opts.currentUser);
  if (!drawing.documentKey || !drawing.updatedAt) return { state: 'empty', svgUrl: '', canEdit };
  const svgPath = drawingSvgPath(opts.tenantId, drawing.okey, drawing.updatedAt);
  return { state: 'ready', svgUrl: `${opts.imgixBaseUrl}/${svgPath}`, documentKey: drawing.documentKey, svgPath, canEdit };
}
