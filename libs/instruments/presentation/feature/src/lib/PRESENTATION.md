# Presentation feature

`@okr/instruments-presentation-feature` holds the smart part of the «Präsentation» instrument
(spec 2.175): a zoomable canvas of items (text, image, video, document, CMS section, frame) and a
path of stops that the player flies through.

## Routes

| Route                                  | Component                | Notes                                  |
| -------------------------------------- | ------------------------ | -------------------------------------- |
| `/presentation/:listId/:contextMenuName` | `PresentationList`       | context menu `add` creates one         |
| `/presentation/edit/:presentationKey`  | `PresentationEditorPage` | canvas in edit mode, path, stop list   |
| `/presentation/:presentationKey`       | player (Task 7)          | target of every «Präsentieren» action  |

The routes themselves are registered with the feature block (Task 10).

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
