# Marketplace (Börse)

**Spec:** `planning/specs/2026-11-28-marketplace-spec.md` (1.183) — phase A.

## Overview

A tenant runs one or more boards («Skiff-Börse», «Fürenand»). Members post listings (offers, on some boards also
requests), others ask questions in the comments or contact the poster directly by chat (Matrix DM) or by e-mail
relay. Board admins approve listings on boards with approval, and see the closed listings.

## Firestore Collections

| Collection | Model | Notes |
| --- | --- | --- |
| `marketplace-boards` | `MarketplaceBoardModel` | one tenant; owner `tenant.<id>` or `group.<okey>` |
| `marketplace-listings` | `ListingModel` | `boardKey`, `state`, `authorKey`; images are `documents` with `folderKeys = ['listing.<okey>']` |
| `resources` | `ResourceModel` | the listing's item (D11): `resources/<listing okey>`, type `marketplace`; left out of every resource list |
| `marketplace-inquiries` | `InquiryModel` | `channel` `dm` (statistics only, no text) or `email` (relayed by `onInquiryCreated`) |

Questions are ordinary `comments` with `parentKey = 'listing.<okey>'`.

## Field Semantics

| Field | Meaning |
| --- | --- |
| `listing.state` | `draft` → `open` (or `submitted` → `open` with approval) ⇄ `reserved` → `closed` → `open` (reopen) |
| `listing.openedAt` / `closedAt` | set by `applyListingAction` on publish/approve/reopen and close |
| `listing.imageKeys` | ordered `DocumentModel` okeys; the first is the card image |
| `listing.commentCount` | maintained by a trigger; never written by the client |
| `listing.resourceKey` | the item: its own okey (own item), a club resource a board admin linked, or `''` (a listing from before D11, shown from its old `properties`) |
| `board.propertyFields` | extra text fields of the item, stored in `item.data` |
| `board.categoryListKey` | a category list, by okey or by name; `''` = no categories |
| `board.requiresApproval` | «Veröffentlichen» becomes «Zur Prüfung senden» (state `submitted`) |

## Who may do what

`getListingActions(listing, board, actors)` (util) decides the ActionSheet. Actors: `author` (the caller wrote
the listing), `boardAdmin` (`isBoardAdmin`: tenant admin for a `tenant.<id>` board, admin of the owning group for
a `group.<okey>` board) and `member`. «Link teilen» is offered on open and reserved listings. Contact
(`canContact`) only on open listings that are not the caller's own.

## Store

- `MarketplaceStore` (component-provided): the tenant's boards, one board's listings (`listOpen`; closed ones only
  for board admins), the review queue (`listSubmitted`, board admins), «Meine Inserate» (`listMine` plus the
  inquiries per listing), the client-side filters (`filterListings`) and the card thumbnails.
- `ListingStore` (component-provided): one listing, its board and its images.
- `ListingActions` (root service): the ActionSheet, the edit modal with the image upload, state transitions,
  remove, share link, DM and e-mail contact. Shared by the three screens so they offer the same actions.

Modals (`ListingEditModal`, `BoardEditModal`, `InquiryEmailModal` from the ui lib) are imported statically:
none of them injects a store, so there is no store ↔ modal cycle, and the list needs the ui lib statically anyway (`ListingCard`).

## Saving a listing

The form writes `state` `open` or `draft` from the publish/draft choice. `open` goes through
`applyListingAction(…, board.requiresApproval ? 'submit' : 'publish', now)`. A new listing with pictures is
created as a draft first (the pictures need its okey for their folder), the pictures are uploaded, then one update
writes `imageKeys` and the final state.

The item (spec 1.183 §6.9, D11): `add()` picks the okey up front (`newListingKey()`) and sets `resourceKey` to it,
so the listing and its item `resources/<okey>` share the key from the first write. The modal dismisses
`{ listing, item, files }`; the listing is written first, then `MarketplaceItemService.save` — the item rule reads
the listing. Editing a listing from before D11 gives it its own item, seeded from its old `properties`. A board
admin can show a club resource instead («Objekt aus den Ressourcen wählen») or go back («Eigenes Objekt
verwenden»); a linked resource is never written from the marketplace. Only the listing trigger deletes an item.

## Components

| Component | Route (Task 7) | Purpose |
| --- | --- | --- |
| `MarketplaceBoardsPage` | `marketplace` | the boards; one board → straight into it (not for tenant admins, who add boards here) |
| `MarketplaceList` | `marketplace/:boardKey` | the board list: segment offers/requests, search, offer kind, category chips with counts, «nur gratis», «Abgeschlossene anzeigen» and «Zur Prüfung» for board admins, list/grid |
| `ListingPage` | `marketplace/:boardKey/:listingKey` | the detail page: carousel, fields, item rows (`itemDetailRows`), links, contact, questions |
| `MyListingsPage` | `marketplace/mine` | the caller's listings grouped by state, with the inquiries received |

## Context menu

One DB menu `c-marketplace` (`MARKETPLACE_CONTEXT_MENU`) with five `call` rows (`MARKETPLACE_CONTEXT_ITEMS`):

| Row name | `url` | Shown to |
| --- | --- | --- |
| `c-marketplace-add` | `addListing` | callers with the board's `postingRole` |
| `c-marketplace-mine` | `myListings` | everybody |
| `c-marketplace-notify` | `editSubscription` | everybody («Neue Inserate melden», phase B; `MarketplaceSubscriptionService`) |
| `c-marketplace-board` | `editBoard` | board admins |
| `c-marketplace-review` | `reviewQueue` | board admins |

The board-admin check is not a role, so the list leaves those rows out by name (`excludeNames`); give them
`roleNeeded: 'registered'`.

## Direct message

«Nachricht» opens the direct room with the author, stores the first message as the room's draft
(`localStorage['chat-draft:<roomId>']`, restored by the message input) and writes an inquiry with `channel: 'dm'`
and no text. The chat-blocked notice (spec 1.107) replaces the chat while it is blocked.

## Library Path

`libs/social/marketplace/feature` — `@okr/social-marketplace-feature`.
