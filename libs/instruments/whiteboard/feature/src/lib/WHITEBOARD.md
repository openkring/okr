# Whiteboard (`instruments/whiteboard`)

A **free-canvas** board — a stripped-down Miro: a wall of draggable **notes** and free-text
**labels** at arbitrary x/y over an optional **template** background. It is the **blank-canvas
baseline** for the designabetterbusiness.tools canvases (a `templateKey` turns it into a Persona /
Journey / … canvas without new code).

This is a **separate primitive** from the grid instruments (`InstrumentModel` — SWOT / PESTEL / BMC /
Eisenhower). Grids are list-per-cell with fractional ranks; the whiteboard is free x/y. They share
the model-factory / i18n conventions, **never the renderer** (spec D1).

## Firestore collection

`whiteboards` — one `WhiteboardModel` document per board, with **embedded** `items[]` (a board is
small and always loaded whole, mirroring `InstrumentModel.topics`). No subcollection, no presence /
live cursors in v1 (last-write-wins per item on `pointerup`).

## Field semantics (`WhiteboardModel`, `@okr/shared-models`)

| Field | Meaning |
|-------|---------|
| `templateKey` | references a **code-constant** `WhiteboardTemplate` (`@okr/instruments-whiteboard-util`); `''` = blank canvas; also `four-quadrant`, `swot`, `eisenhower`, `bcg` (with axis `captions` and zone `symbol`s), `effort-benefit`, `stakeholder`, `risk` (built by `matrixTemplate`), `retrospective`, `kanban` (built by `columnsTemplate`). Each zone's `hintKey` explains what belongs there; the (i) button in the editor toolbar shows them (not on the blank canvas). The shape is code; the placed items are data. |
| `items[]` | embedded `WhiteboardItem`s. `kind` = `sticker` (a **note**; the stored value kept its old name) \| `label` \| `drawing` \| `icon`; `icon` = the icon's name with its set (`filetypes:pdf`), only for kind `icon`; `text` = the name shown on the canvas; `description` = only in the edit dialog, `url` = shown as a link icon in the note's upper right corner (`getItemLink`), both absent on older items; `w`/`h` 0 = sized to its content (`isAutoSized`); `x/y/w/h` in **unscaled canvas coordinates** (pan/zoom lives on the viewport wrapper, not the item); `color` (note tint / label text colour, `''` = theme default); `ownerKey` (optional `Person`). |
| `author` | `AvatarInfo` of the creator/owner. |
| `visibility` | extends visibility beyond author + privileged. |

Which template **zone** an item sits in is **not stored** — it is derived from position via
`zoneAtPoint` (`@okr/instruments-whiteboard-util`); "drag from zone A to B = reclassification" is a
hit-test side effect, not persisted state.

## Store — `WhiteboardStore`

Component-provided signal store. Lists boards (tenant-scoped `searchData`), streams the open board
live, and turns canvas intents into single-document writes:

- **move** → `moveItem(key, x, y)` — one position write on `pointerup` (D4: no form state to lose).
- **resize** → `resizeItem(key, w, h)` — one size write on `pointerup`, dragged from the corner handle of
  any item; at least 60 × 32 and never past the canvas edge (`clampItemSize`).
- **add** → `addItem(kind, x, y)` — appends a new item.
- **tap** → `editItem(item)` — opens the per-item modal, which edits a **clone**; the live stream
  keeps the board fresh underneath and the merge writes to the **latest** board on save/delete.
- board CRUD (`add` / `editMeta` / `delete`) via the metadata modal.

## Components

| Component | Lib | Role |
|-----------|-----|------|
| `WhiteboardList` | feature | board list + ActionSheet (open / edit / delete). |
| `WhiteboardEditorPage` | feature | full-page canvas host; reads `:whiteboardKey`, wires canvas → store. |
| `WhiteboardEditModal` | feature | create/rename metadata (name, description, template, tags). |
| `WhiteboardItemEditModal` | feature | per-item editor (name, description, link, colour, delete); read-only for viewers. |
| `WhiteboardTemplateInfoModal` | feature | read-only: what the board's template is for and what belongs into each field. |
| `WhiteboardCanvas` | ui | dumb pan/zoom renderer — hand-rolled DOM + CSS transform, native pointer drag; emits intents. |
| `WhiteboardForm` / `WhiteboardItemForm` | ui | pure Signal-Forms field sets. |

## Routes

- `/whiteboard/:listId/:contextMenuName` → `WhiteboardList` (`isPrivilegedGuard`).
- `/whiteboard/:whiteboardKey` → `WhiteboardEditorPage`.

## Note colour

A note without a colour is yellow (`DEFAULT_NOTE_COLOR`). Saving a note in its dialog remembers its
colour on the device (`localStorage`), and the next new notes start with it, so everybody can write in their own colour.

## Stretched and turned view

- `stretchTemplate` (util) stretches the fields of a template to the window; the room for axes and margins keeps its
  size. **Stored positions stay in template units**: `WhiteboardCanvas` converts with `toShown` / `toStored`, and must
  emit stored positions only (`storedItem`). Items keep their size; near the right or bottom edge they are shown moved
  back onto the board (`keepInside`). Fields never shrink below `MIN_FIELD_SCALE`; then the board is panned. The blank
  wall, print and export are not stretched.
- «Um 90 Grad drehen» in the settings (touch devices, existing boards) turns the board by 90° clockwise. It is kept per
  device and board in `localStorage`, never in the model; turning alone does not save the board.

## Context menu of the editor

Fixed rows in `WhiteboardEditorPage` (not `menuItems`): settings, add text, add drawing, add icon (all four only with the edit
right), print (not in the native app), share, export. The canvas itself only keeps the plus button for a note.

- **Print and export** draw the board from its data on a 2D canvas (`whiteboardToPng`, ui lib), independent of zoom and
  dark mode. Item sizes and colours there must stay in step with the styles of `WhiteboardCanvas`. A template shows
  whole; the blank wall is cut to its items (`boardImageBounds`). The CSV list is `boardListRows`.
- **Icon** opens `IconSelectModal` (`@okr/cms-icon-feature`, loaded on demand). An icon is square (`DEFAULT_ICON_SIZE`,
  `MIN_ICON_SIZE`); its colour only reaches icons without colours of their own, on the canvas through `ion-icon`, in the
  picture through `tintSvg`. Its name is the tooltip; the CSV list has it only when something was written on it.
- **Share** passes on the link by email, chat message (after a confirmation), QR code or clipboard. The link gives no
  rights: who may see or change a board is set by role in its settings. There is no invitation of individual people.

## Library paths

`@okr/instruments-whiteboard-{util,ui,data-access,feature}` under `libs/instruments/whiteboard/`.

## Scope (v1) & deferred

**In:** notes + free-text labels, pan/zoom, template background/zones, PNG-free CRUD, embedded
persistence. **Deferred:** arrows/connectors, freehand, images (would push toward a canvas library —
Konva); live presence/cursors (Realtime DB); PDF export; inviting individual people; version snapshots; mobile zone-list
fallback. See `planning/ideas/2026-07-20-whiteboard-spec.md`.
