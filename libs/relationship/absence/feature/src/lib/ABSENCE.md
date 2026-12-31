# Abwesenheiten (absences)

## Overview

Whole days a person is away. Every member of the tenant sees period and reason; the icon next to the name shows it.
Design: `planning/specs/2026-12-31-absence-design.md`.

## Firestore collection

`absences`: one document per absence, `tenants` = `[tenantId]`. Periods of one person may overlap. Fields and their
meaning: `AbsenceModel` in `@okr/shared-models`.

Written by the person, privileged or memberAdmin. Deleting archives and keeps the reason; only the operator reads
archived absences, so every query carries `isArchived == false`. The rules list every field of `AbsenceModel` and
`AvatarInfo` and cap the texts: a new field needs a rules deploy before the app writes it.

## Store

`AbsenceStore` (root), loaded with `loadAbsenceStore()` so that store, modal and form stay out of the start bundle:

- `own`: the signed-in person's absences, current and future ones first, then the past ones
- `mayChange(absence)`, `add(person?)`, `edit(absence)`, `remove(absence)`

`createdByKey` is always the caller, also when an admin enters the absence for somebody else.

## Saving

`AbsenceEditModal` saves and answers with the saved absence. Without a connection it says so and stays open:
Firestore would keep the write waiting and never answer. After a failed write it stays open too; the one error toast
comes from `FirestoreService`, which gets its text from the modal.

## Declining events

Only for one's own absence, once, on save, for the events that exist then. The checkbox is an action: it is not stored
and starts unticked each time.

1. `AbsenceDeclineService.find` reads events and invitations from the server (15 s limit). An error saves nothing.
2. `planDeclines` (`util`) sorts them into declined, locked and organised by the person, without those already over today; `AbsenceDeclineModal` shows them.
   Closing it saves nothing.
3. The absence is saved. If that fails, nothing is declined.
4. `AbsenceDeclineService.declineConfirmed` checks the age of what was confirmed. If saving took more than 15 s, nothing is
   declined. If the search is more than 60 s old, it runs again and only events that are still open are declined; if that
   search fails, none. Everything not declined is listed, except events the person has declined themself meanwhile.
5. `AbsenceDeclineService.decline` answers one event after the other through the paths of a normal answer. A failed event
   does not stop the others; one without an answer within 15 s does, as the connection is gone.
6. The modal closes; one toast, or one alert with the events that could not be declined. Should it stay open, it now
   changes the stored absence and never creates a second one.

Closing the edit modal during 3 to 5 does not stop the work, and the result still shows.

## List

`/absence/all/c-absences` (feature block `absence`) shows current and future absences to every registered member: name,
period, reason. Filters: name, group (active person members) and a day from today on.

- `AbsenceListStore` drops absences that ended before today itself, as the live query is renewed only after midnight.
- `AbsenceService` and the group query use `searchDataWithMeta` with `checkAnswer`. After a failure, or when only an empty
  cache answers, `loadFailed` shows «Die Abwesenheiten konnten nicht geladen werden.» instead of an empty list.
- Details are open to everybody. Changing and deleting follow `mayChangeAbsence`.
- Entering an absence for somebody else is for `privileged` and `memberAdmin`. The list hides the menu button from others,
  and the store checks the roles again.
- The route uses `loadAbsenceList`, not an `import()` of the barrel, which the profile imports statically.

## Components

- `AbsenceList` (`feature`)
- `AbsenceForm` (`ui`), `AbsenceEditModal` and `AbsenceDeclineModal` (`feature`)
- `AbsencesAccordion` (`@okr/profile-feature`): the section «Abwesenheit» in the profile
- `AbsenceIcon` and `AbsenceHint` (`ui`): show an absence next to a name or in a form

## Library path

`libs/relationship/absence/{data-access,feature,ui,util}` — `@okr/relationship-absence-*`.
