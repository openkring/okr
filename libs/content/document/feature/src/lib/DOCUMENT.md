# Document Domain

## Overview

The Document domain manages files stored in Firebase Storage and tracked in Firestore. A `DocumentModel` represents any file: images, PDFs, spreadsheets, videos, or any binary. Documents can be organized into `FolderModel` hierarchies (many-to-many: a document can belong to multiple folders). The domain supports version chains (`priorVersionKey`), external URLs, and automatic metadata derivation from uploaded files.

The `DocumentStore` provides a rich list view with multiple filter dimensions (`listId`, `type`, `source`, `tag`, `searchTerm`). The `listId` prefix determines which subset of documents to show:

- `p:<path>` — all documents whose `fullPath` starts with the given path
- `t:<tag>` — all documents tagged with the given tag
- `f:<folderKey>` — all documents belonging to a specific folder

## Firestore Collection

Collection name: `docs`

## Field Semantics

| Field | Type | Description |
|---|---|---|
| `okey` | string | Firestore document ID (stripped on write, re-attached on read) |
| `tenants` | string[] | Multi-tenancy isolation; queries always filter by tenantId |
| `isArchived` | boolean | Soft-delete flag |
| `index` | string | Search index string |
| `tags` | string | Comma-separated tags |
| `folderKeys` | string[] | `FolderModel` okeys this document belongs to (many-to-many) |
| `fullPath` | string | Firebase Storage path: `{/dir}/baseName.extension` |
| `description` | string | Human-readable, translatable file name |
| `title` | string | Short display title |
| `altText` | string | Accessible alt text (primarily for images) |
| `type` | string | Document category (e.g. `marketing`, `doc`, `hr`, `finance`, `legal`) |
| `source` | string | File origin: `name`, `storage`, or `external` |
| `url` | string | Public download URL or URL of the original external file |
| `mimeType` | string | MIME type from Firebase Storage `contentType` |
| `size` | number | File size in bytes |
| `authorKey` | string | `okey` of the `PersonModel` who authored the document |
| `authorName` | string | Denormalised author display name |
| `dateOfDocCreation` | string | Date the document was originally created |
| `dateOfDocLastUpdate` | string | Date the document was last modified |
| `locationKey` | string | Optional reference to a location (e.g. where a photo was taken) |
| `hash` | string | SHA-256 hash of the file for integrity checking |
| `priorVersionKey` | string | `okey` of the previous version of this document (version chain) |
| `version` | string | Arbitrary version string (e.g. `1.0`, `2024-03-01`) |

## Firebase Storage Layout

Files are stored at: `tenant/<tenantId>/document/<filename>`

Section uploads use: `tenant/<tenantId>/section/<sectionId>/image/<filename>` or `.../file/<filename>`

## State (DocumentStore)

The `DocumentStore` (NgRx Signal Store) holds:

- `documentKey` — key of the single document being viewed/edited
- `listId` — active filter scope (`all`, `p:`, `t:`, or `f:` prefix)
- `searchTerm`, `selectedTag`, `selectedType`, `selectedSource` — additional filters
- `documentsResource` — full tenant document list ordered by `fullPath`
- `documentResource` — single document stream keyed by `documentKey`
- `subfoldersResource` — child folders when `listId` starts with `f:`

Notable store actions:

- `add(priorVersionKey?)` — picks a file, uploads to Storage, creates `DocumentModel`, navigates to the detail page; sets `version = '1.0'` for new files
- `addFiles()` — batch upload: picks multiple files, uploads each, creates a `DocumentModel` per file, assigned to the current folder
- `addFolder()` — prompts for a name, creates a nested `FolderModel`, then navigates into it
- `update(document)` — starts a new version chain entry by calling `add(document.okey)`
- `getRevisions(document)` — follows `priorVersionKey` backwards to build the full version history
- `edit(document)` — navigates to `/document/<okey>` detail page
- `delete(document)` — confirmation-guarded deletion
- `preview(document)` — opens `document.url` in the Capacitor browser
- `download(document)` — opens `document.url` in a new browser tab

## Key Components

| Component | Selector / Role |
|---|---|
| `DocumentList` | List view with `listId`-scoped filtering, subfolder navigation, multi-file upload |
| `DocumentAccordion` | Collapsible accordion embedding a document list (used inside other features) |

## Data Access

`DocumentService` (`@okr/document-data-access`) and `FolderService` (`@okr/folder-data-access`) are the Firestore gateways. `UploadService` (`@okr/avatar-data-access`) handles Firebase Storage uploads.

## Version Chain

Documents form an optional linked list: `priorVersionKey` points to the previous version's `okey`. `getRevisions()` traverses this chain and returns all versions ordered from newest to oldest. The `version` field holds a human-readable version identifier.

## Verwaiste Dateien (`/document/orphans`)

`DocumentOrphans` / `DocumentOrphansStore` (moved from AOC, spec 1.101 phase 2; reached from the Dokumente context menu, admin only). Lists every file under `tenant/{tenantId}/` in Storage that has no `docs` entry (via the `listTenantStorageFiles` callable, which requires `roles.admin`) and offers per-file actions (download, create the document, copy path or link, delete) plus a bulk create above 10 files.

## Offline-Ordner (1.237)

A member can pin a folder (sub-folders included) in the document list. `OfflineFolderService`
(`@okr/document-data-access`) stores its documents (PDF, images, the PDF rendering of Office files) on the device
and keeps them in sync. Videos and external links are not stored.

- **Gate:** `isOfflineFolderApp(Capacitor.isNativePlatform(), appId)` with `OFFLINE_FOLDER_APP_IDS`
  (`org.bkaiser.kring`, `.bkg`, `.bka`) from `@okr/document-util`. Web and every other native app see no pin action.
- **Loading:** the service is imported lazily by `offline-folder.provider.ts` from the app initializer.
- **Files:** `Directory.LibraryNoCloud` (never in the iCloud backup), per user in `offline/<tenantId>/<uid>/`, an
  `index.json` plus `files/<docKey>[.<ext>]`. `parseOfflineIndex` drops entries that do not match `OFFLINE_FILE_PATTERN`.
- **Never `Filesystem.downloadFile()` into `LibraryNoCloud`:** it does not know that directory. iOS writes to `Documents`
  without an error, Android refuses. The store downloads into `Cache` and moves the file.
- **Download:** always via the Storage path (`getDownloadURL(ref(storage, path))`), never `doc.url`. Wi-Fi only by
  default, confirmation above 200 MB; the estimate counts only files not stored at their current version. Free
  space is not readable on Capacitor 8, so the browser storage estimate is used; 0 means unknown and skips the 1 GB
  refusal.
- **Delete only on a server answer:** a copy is removed only when the sync got the document or folder gone from the
  server (not from the cache). A folder that vanished is reported once as `lostFolders`.
- **Write lock:** while offline in an enabled app, `DocumentList.writeLocked` blocks add, upload, edit and delete and
  shows `offline_writeLocked`. The pin action is hidden while offline (the size estimate needs the server).
- **Page:** `/document/offline` (`OfflineFoldersPage`), reached with «Offline Daten» in the list's context menu, or in a
  «…» of its own when the list is embedded (`offlineMenuPlace`; the group view hoists it into the group toolbar); it shows the pinned folders,
  progress and the empty state. Offline the list falls back to the stored documents and the sub-folders of the folder
  (`offlineFolderDocuments`, `offlineChildFolders`), filtered by the store's `matchesViewFilters`.
- **Viewer:** `OfflineDocumentViewerModal` for PDF and image; other types go through the share sheet.
- **Logout:** the whole area of the user is wiped; a download that finishes after the logout is deleted.

## Offline-Seiten (1.247)

The same page (`/document/offline`) has a «Seiten» area: a member saves every CMS page below a main-menu entry.
`OfflinePagesService` shares the gate, the mobile-data switch and the area of `OfflineFolderService`.

- **Texts** are not copied: the service reads `<key>_<tenantId>` and `<key>` of each page and section from the server,
  which fills Firestore's persistent cache for the page view.
- **Images** (every `tenant/…` image path in those documents) are stored at 1600 px in `pages/`, listed in
  `pages-index.json`, and registered with `setOfflineImages` (`@okr/shared-config`).
- **Showing them:** renderers call `displayImageUrl()`. Everything that stores, mails, copies or downloads an address
  keeps `resolveImageUrl()`: a device address must never leave the device.
- **Sync:** on start, resume and reconnect the pages are read again at most every 6 hours; the refresh button always
  reads. A failed read changes and deletes nothing.
