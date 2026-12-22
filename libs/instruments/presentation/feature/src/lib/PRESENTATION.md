# Presentation feature

`@okr/instruments-presentation-feature` holds the smart part of the «Präsentation» instrument
(spec 2.175): a zoomable canvas of items (text, image, video, document, CMS section, frame) and a
path of stops that the player flies through.

## Data

Collection `presentations` (`PresentationCollection`), model `PresentationModel` in `@okr/shared-models`.
One document holds the whole presentation; items and stops are embedded arrays, like
`WhiteboardModel.items`.

| Field                                           | Meaning                                                                                                                                                                                 |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`, `description`, `tags`, `notes`, `index` | base-model fields                                                                                                                                                                       |
| `author`                                        | `AvatarInfo` of the creator                                                                                                                                                             |
| `isPublished`                                   | false: editors only; true: every registered user of the tenant                                                                                                                          |
| `autoAdvance`                                   | the player starts in automatic mode                                                                                                                                                     |
| `defaultDwellMs`                                | auto-advance time for stops with `dwellMs` 0 (default 5000)                                                                                                                             |
| `loop`                                          | automatic mode starts over after the last stop                                                                                                                                          |
| `background`                                    | canvas colour, `''` = theme default                                                                                                                                                     |
| `items[]`                                       | `key`, `kind` (`text` `image` `video` `document` `section` `frame`), `x` `y` `w` `h` `rotation` `z`, `text`, `refKey`, `url`, `color`                                                   |
| `stops[]`                                       | `key`, `kind` (`item` `viewport` `overview`), `itemKey`, `x` `y` `w` `h` `rotation`, `transition` (`fly` `cut` `fade` `pan`), `durationMs`, `easing`, `viaOverview`, `dwellMs`, `notes` |

Positions are in unscaled canvas coordinates; the camera is applied by the viewport and never stored.
The order of `stops` is the path; each stop carries the leg that leads into it.

## Components

| Lib           | Component                                                                         | Role                                                  |
| ------------- | --------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `feature`     | `PresentationList`                                                                | list with «Präsentieren» for all, edit for editors    |
| `feature`     | `PresentationEditorPage`                                                          | canvas in edit mode, stop list                        |
| `feature`     | `PresentationPlayerPage`, `PresentationPlayer`                                    | full-screen player, manual and automatic mode         |
| `feature`     | `PresentationPresenterPage`                                                       | presenter view with notes, second window              |
| `feature`     | `PresentationPrintPage`                                                           | one stop per A4 landscape sheet                       |
| `feature`     | `PresentationSectionItem`                                                         | renders a CMS section through `SectionDispatcher`     |
| `feature`     | `PresentationEditModal`, `PresentationItemEditModal`, `PresentationStopEditModal` | meta, item and stop dialogs                           |
| `ui`          | `PresentationCanvas`, `PresentationItemView`                                      | zoomable canvas and one item                          |
| `ui`          | `PresentationForm`, `PresentationItemForm`, `PresentationStopForm`                | Signal Forms with Vest suites from `util`             |
| `util`        | camera maths, validations, i18n keys, `presentation-sync`                         | pure functions and the BroadcastChannel message types |
| `data-access` | `PresentationService`                                                             | Firestore access through `FirestoreService`           |

The presenter view and the player talk over one `BroadcastChannel` (same device only).

## Routes

Registered by the `presentation` feature block (`feature-catalogue.ts`), all under `/presentation`
behind `isAuthenticatedGuard`.

| Route                                      | Component                   | Extra guard                          |
| ------------------------------------------ | --------------------------- | ------------------------------------ |
| `/presentation/edit/:presentationKey`      | `PresentationEditorPage`    | `isContentAdminGuard()`              |
| `/presentation/presenter/:presentationKey` | `PresentationPresenterPage` | `isContentAdminGuard()`              |
| `/presentation/print/:presentationKey`     | `PresentationPrintPage`     | none                                 |
| `/presentation/:listId/:contextMenuName`   | `PresentationList`          | none; context menu `add` creates one |
| `/presentation/:presentationKey`           | `PresentationPlayerPage`    | none; target of every «Präsentieren» |

The fixed prefixes come before the two-segment list route.

## Firestore rules

- Read: tenant members, but a member only reads documents with `isPublished == true`; `contentAdmin`
  and `admin` read all.
- Create, update, delete: `contentAdmin` or `admin` of the tenant, only while writes are open.
- The rule must be deployed before the feature works; without it the default deny applies.

## Store

`PresentationStore` is component-provided (list and editor page each get their own instance).

- `presentations()` streams `PresentationService.list(canEdit)`: content admins see drafts, members
  only published presentations.
- `setPresentationKey(key)` streams one presentation into `presentation()`.
- `canEdit()` is `canEditPresentation(currentUser)`, i.e. `contentAdmin` (or `admin`).
- Item writes: `addContent`, `moveItem`, `resizeItem`, `editItem` (modal; role `delete` removes the
  item and its item stops).
- Stop writes: `addStop`, `editStop` (modal; role `delete` removes the stop), `moveStop`.
- Meta: `add`, `editMeta`, `delete`.

Modals are loaded with `await import()` from the store (store↔modal DI contract).

## Rules

- **Write at write time.** Every write reads `presentation()` when it runs and applies exactly one
  change to a copy of it, so a change streamed in from another editor is never overwritten by a stale
  snapshot. The streamed value itself is never mutated.
- **Content admins only.** All writes return early unless `canEdit()`; the Firestore rule enforces
  the same.
- **Viewport.** Editing needs a viewport of at least `EDIT_MIN_WIDTH` (768 px,
  `canEditOnViewport`). Below it the editor shows a note and «Präsentieren», and the list hides
  «Bearbeiten».
- **Sections.** A `section` item stores the section key in `refKey`. `PresentationSectionItem`
  renders it through `SectionDispatcher`; a missing or unreadable section shows a placeholder.
- **Media.** Image, video and document items come from `FILE_SOURCE_PICKER`. An image item's `url` is
  the storage path (the item view builds the imgix URL); a document or video item keeps the document
  key in `refKey` and its URL in `url`.

## Example

```typescript
const store = inject(PresentationStore);
store.setPresentationKey(key);
await store.addStop('overview');
```

## Known limits

- Presenter notes (`stop.notes`) live in the same document, so a member can read them once the
  presentation is published. The presenter view is guarded, the data is not. Editor-only notes are an
  open owner decision.
- A video must be a stored mp4 or mov file; there is no streaming or embed.
- The add-content dialog picks existing files only; there is no upload from the device.
- The presenter view works on the same device only (BroadcastChannel); there is no remote control.
- The public auto-play movie (read without login) is postponed.
- No pinch-zoom on touch devices; touch pans and uses the controls.
