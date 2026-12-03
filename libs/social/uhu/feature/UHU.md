# UHU feature — «Users help users» (phase A)

Pages and store of the first-level (1LS, all clubs) and second-level (2LS, one club) helper network. Spec:
`planning/specs/2026-11-29-users-help-users-spec.md`.

## Pages

| Route | Component | What it does |
| --- | --- | --- |
| `uhu` | `UhuHomePage` | «Hilfe finden», «Meine Anfragen», the one-line intro; context menu «Mein Helferprofil» (operator: «Meldungen prüfen»). The library entry stays hidden until phase B. |
| `uhu/helpers` | `UhuHelperList` | Segment «Allgemein» (1LS) or «In unserem Verein» (2LS, admins first); filters topic, language, «Anruf möglich». A tap opens the profile; «Anfrage senden» opens the request form. |
| `uhu/requests` | `UhuRequestList` | Segments «Ich frage» and «Ich helfe», grouped by state; per request an ActionSheet. |
| `uhu/requests/:key` | `UhuRequestPage` | Detail: state, other person, channels, contact details once given, thanks and rating, two other helpers after a decline or expiry. |
| `uhu/moderation` | `UhuModerationList` | Operator only: open reports, «Ausblenden» or «Verwerfen». |

Every page provides its own `UhuStore`. When the tenant does not list `uhu` in `enabledFeatures`, the pages show a
note and nothing else.

## Store

`UhuStore` holds the filters, the helper lists, the person's own profiles and requests, and the open reports.

- Topics come from the system category `uhu-topics` (`AppStore.tryGetCategory`). The store builds a
  `Record<key, label>` for the helper card and two parallel `string[]` for the forms. A missing or empty category
  shows no chips.
- `isRated` is asked from the `getUhuRequestState` callable and cached per request; no client can read `uhu-rated`.
- Before `sendUhuRequest`, `preferredChannels` is pruned to the channels the helper offers (the model default
  `['chat']` may not be offered).
- A request is checked with `checkSendRequest` first; its codes become toasts.
- The modals of `@okr/social-uhu-ui` are imported statically (they inject no store). The profile host modal of this
  lib is loaded with `await import()`.
- «Chat öffnen» goes to `/private/chat/c-contentpage` with `selectedRoom` set to `matrixRoomId`.
