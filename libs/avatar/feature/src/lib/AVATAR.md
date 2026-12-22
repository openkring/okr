# Avatar Domain

## Overview

The Avatar domain manages profile images (avatars) for models — primarily persons, orgs, and groups. It handles:

- Uploading photos from the device camera via Capacitor.
- Storing and retrieving avatar images in Firebase Storage under the path `avatar/<modelType>.<key>`.
- Displaying a circular avatar image in a toolbar with an optional title and subtitle.
- Zooming an avatar image in a modal when tapped in read-only mode.
- Falling back to a default SVG icon (from imgix CDN) when no photo has been uploaded.

## Firestore Collection

Collection name: `avatars`

The `AvatarModel` is a lightweight metadata record that points to the Firebase Storage path.

## Field Semantics

| Field | Type | Description |
|---|---|---|
| `okey` | string | Firestore document ID — conventionally `<modelType>.<modelKey>`, e.g. `person.abc123` |
| `tenants` | string[] | Multi-tenancy isolation; queries always filter by tenantId |
| `storagePath` | string | Relative path to the image in Firebase Storage |
| `isArchived` | boolean | Soft-delete flag |

## Key Components

### AvatarToolbar (`bk-avatar-toolbar`)

Presentational toolbar that shows a circular avatar image, an optional title, and an optional subtitle. Inputs:

| Input | Type | Description |
|---|---|---|
| `key` | string (required) | Composite key `<modelType>.<modelKey>`, e.g. `person.abc123` |
| `modelType` | `'person' \| 'org' \| 'group'` (required) | Determines the default fallback icon |
| `showChoices` | boolean | Offers the pictures uploaded earlier in the zoom view of the title (only when `readOnly` is false); set by the profile |
| `readOnly` | boolean | If false, a camera icon overlay is shown and clicking triggers photo upload |
| `alt` | string | Alt text for the image |
| `title` | string? | Displayed below the avatar |
| `subTitle` | string? | Displayed beneath title; `tel:` or `mailto:` prefixes render as clickable links |
| `color` | ColorIonic | Toolbar color |

Output: `imageSelected` — emits the picked image as a `File`; the host uploads it (e.g. `AvatarService.saveAvatarPhoto`).

### AvatarToolbarStore

NgRx Signal Store (provided at component level). Key behaviours:

- `setKey(key)` / `setModelType(modelType)` — Update state from component inputs via an `effect()`.
- `urlResource` — `rxResource` that calls `AvatarService.getRelStorageUrl(key)` reactively; falls back to `getDefaultIcon(modelType)` when the storage URL is empty.
- `url` (computed) — calls `AvatarService.getAvatarUrl(key, defaultIcon)` to build the full imgix URL.
- `showZoomedImage()` — Opens the shared zoom view for the avatar's storage path. The view sizes the image itself, so no dimensions are read; the shared `IMAGE_STYLE_SHAPE` is passed unchanged and must never be written to.
- `showZoomedImage(title, true)` — additionally lists this tenant's uploads of the subject (`AvatarService.listAvatarChoices`) as a thumbnail strip; a tap asks for confirmation, then `AvatarService.selectAvatar` points the avatar at that picture. Nothing is uploaded or deleted.
- `uploadPhoto()` — Picks one image through the app's file-source picker (`FILE_SOURCE_PICKER`: upload, gallery, camera); without a picker, the plain file dialog (`UploadService.pickFile`). Resolves to a `File`, or `undefined` when cancelled.

## Related Libraries

| Library | Purpose |
|---|---|
| `@okr/avatar-data-access` | `AvatarService` (storage URL resolution), `UploadService` (camera/upload) |
| `@okr/avatar-ui` | `AvatarDisplay`, `AvatarSelect` — presentational avatar widgets |
| `@okr/avatar-util` | `getDefaultIcon(modelType)` — maps model types to fallback SVG icon names |

## Library Path

`@okr/avatar-feature` (`libs/avatar/feature/src/lib/`)
