# Diary Domain (places and people repair page)

## Overview

The diary was imported once from Google Drive. Since 2026-10-24 the app is the master of the diary
(spec 1.117): the import and its two Cloud Functions (`dryRunDiaryImport` / `commitDiaryImport`)
are retired, because a further run would overwrite entries edited in the app. This lib holds the
single screen that repairs what the import could not match: `/diary/import`, `isAdminGuard`,
reached from the Tagebuch context menu.

It shows every location and person the diaries mention, resolved and unresolved side by side,
with the repairs on each unresolved one.

## Why the lists come from `diaries`

The lists are aggregated from the stored `DiaryModel` documents, so every row is actionable: the
repair is written onto the entries the reference appears in.

## Field semantics this screen depends on

| Field | Meaning |
|---|---|
| `DiaryModel.locations` | `AvatarInfo[]`, ordered; the **first entry is the main location** (Hauptort) that weather, trip map and the list label read. `key` = a linked `LocationModel`; `key ''` = free text in `name1`/`label` |
| `DiaryModel.people` | `AvatarInfo[]`; `key` = a linked `PersonModel`; `key ''` = a free-text person, name split into `name1`/`name2` like `selectPersonAvatar` |
| `DiaryModel.date` | `yyyyMMdd`, but NOT always a calendar date (`DiaryScope`) — rendered via `formatDiaryDate`, never date arithmetic |

Linking a free-text entry replaces it **in place** (`replaceDiaryAvatar`), so linking never moves the
main location. References group by `diaryAvatarId`: the key for a linked entry, else the
normalised text (`normaliseLocationLabel` for places), so 'Zürich ZH' and 'Zuerich' are one row
rather than two half-used ones.

### Legacy fields (removed)

Before spec 1.117 an entry carried `location` (one avatar), `customLocationLabel` (its free-text
fallback), `places[]` (slugs) and `customPeopleLabels[]`. A one-off script converted every document
to `locations`/`people` on 2026-10-24 (spec 1.117 D6); a dry run on 2026-10-31 found no document
left with a legacy field, so the read-side shim, its helpers and the script were deleted.
`withDiaryLocations` now only fills missing `locations`/`people` with `[]`.

## Components

| File | Role |
|---|---|
| `diary-import.ts` | the screen: a card per reference kind |
| `diary-import.store.ts` | component-provided `signalStore`; owns the diaries stream and performs every write |
| `diary-reference-list.modal.ts` | the places/people list — search + all/open/matched filter, `checkmark` vs `help` per row |
| `diary-usage-list.modal.ts` | the diaries one reference appears in, with 'create' / 'link' per entry |

Both modals only pick; the store acts and re-opens them, so an admin can work through the open
rows without restarting. That is also why neither modal injects the store (see the store↔modal
DI contract in the `new-feature` skill).

## Firestore

`diaries` — read and written by the AUTHOR only (`authorKey == request.auth.uid`), admin
included. `DiaryService.list` therefore filters on `authorKey` alone server-side and applies
`isArchived`/tenant in memory: a second `where` clause would demand a composite index for a
collection that only ever holds one person's own entries.

## Export to Drive (spec 1.34 Teilprojekt 4)

The app is the master; the Drive archive's md files are an export. The Cloud Function trigger
`onDiaryDocWritten` (`apps/functions/src/diary/export-diary.ts`) writes a **day** entry of the archive
owner into `archive/202x/yyyy/MM/<day>/` on every save that changes an exported field:

- an app entry gets a new file `yyyyMMdddiary<Title>.md` (`toDiaryFile`); the day folder is created when
  missing and its id written back to `driveFolderId`;
- an archive file gets only the changed parts (`changedExportParts` + `mergeDiaryFile`): nav line,
  `## Bilder`, the `*Original:*` footer and unknown frontmatter keys stay byte for byte.

It never touches Drive for: a delete, an archive, an aggregate (`scope` month/year), another author,
or a write of `albumKeys`/`index`/`media`/`driveFolderId` only. Two diary files in one folder, or two
candidate day folders, are skipped and logged, never guessed. Entries from before the trigger are
caught up per year with the owner-only callable `exportDiaryBacklog({ year, dryRun })`. A run stops after
about 8 minutes and returns `nextDate`; call again with `fromDate: nextDate` to go on. A file with
CRLF line endings or without frontmatter is skipped (`unparsed`), and an empty stored day folder that
sits in the trash is replaced by a fresh lookup.

## Automatische Einträge (spec 1.245)

`diarySources/{uid}.automation` holds the settings; the context menu opens `diary-automation-edit.modal.ts`. Missing = off.

- **Entry of the day:** the job `diaryDailyEntries` (`halfHourlyJobs`) creates a **draft** at the diary's time in its own
  time zone. A draft, because `appendToDiary` never adds a line to a final entry. The Drive export waits until the
  author has written something, since the title is part of the file name.
- **Place, morning and evening:** `DiaryAutomationService` runs when the app starts, comes to the front or is online again.
  It queues the position on the phone (a `user.` offline snapshot, removed at logout) and sends it with `recordDiaryPosition`. The app has to be opened
  once after each time; a closed web app cannot read the position.
- **Which place:** `nearestDiaryPlace` takes the nearest location within 30 km. A location with the property `radiusKm`
  stands for a wider area (a sea leg) and is used only when no plain place is near.

`provideDiaryAutomation()` belongs in the `app.config.ts` of an app that holds a diary, today only bka.

## Alben

Albums (spec 1.114) give a quick way into the diary by person, location, event, trip, tag and date.

| Piece | Role |
|---|---|
| `diary-albums.modal.ts` | the «Alben» modal: segments Personen, Orte, Ereignisse, Reisen, Tags, Datum; picking one applies a filter to the list |
| `diary-album-edit.modal.ts` / `diary-album.form.ts` | create or edit a person, location or event album (title, notes, resolved `ref` or event slug) |
| `diary-trip.page.ts` | the trip page: days of the trip, route map (`okr-leaflet-map`) and notes |
| `diaryAlbums` | personal per-author collection, document id `tenant__author__kind__ref`; tags and trips have no album document |

**Filter.** The list holds one filter. An album or a trip is a `array-contains` query on
`DiaryModel.albumKeys` (or `tripKey`); the Datum segment is a range. Combining an album with a date
merges both into the single active filter (`{...current, from, to}`). The date filter is not carried in
the URL and is lost on reload.

**`albumKeys`.** Derived keys (`person.p1`, `location.l1`, `event.anrudern`, `tag.Familie`) computed
by `diaryAlbumKeys` in the util lib from people, locations, events and tags. Never edited by hand; every
write recomputes them. Trip queries use the index `authorKey`, `tenants`, `tripKey` and sort in memory.

**Scripts** (dry run is the default, `--write` must be explicit, `--tenant` is validated):

- `scripts/backfill-diary-album-keys.mjs` fills `albumKeys` on existing entries.
- `scripts/seed-diary-event-albums.mjs` seeds event albums from the Drive notes; orphan slugs only
  with `--with-orphans`.

## Library Path

`libs/content/diary/{util,data-access,feature}` → `@okr/content-diary-{util,data-access,feature}`
