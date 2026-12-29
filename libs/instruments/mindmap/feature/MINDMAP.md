# Mindmap

A map grows from one central topic; every topic can have subtopics. The app calculates all positions. Design:
`planning/specs/2026-12-29-mindmap-design.md`.

## Parts

| Part | Role |
| --- | --- |
| `MindmapModel` (`shared-models`) | one document per map in `mindmaps`, topics as a flat list `nodes[]` |
| `instruments/mindmap/util` | tree operations, `layoutMindmap`, `MindmapSaver`, limits, validations |
| `instruments/mindmap/ui` | `MindmapCanvas` owns the view (pan, zoom, drag, name field), the parent owns the topics |
| `instruments/mindmap/feature` | `MindmapStore` holds the topics while editing; page, list, modals |

## Rules to keep

- **Tree operations return a new list** and repair what is broken: a topic without parent goes below the centre, a loop is
  cut, a second centre becomes a subtopic. Never edit `nodes` by hand.
- **Positions are never stored.** The browser measures each topic (`ResizeObserver`), `layoutMindmap(nodes, sizes)` places it.
  A new topic is transparent until it is measured. Do not use `visibility: hidden` for that: its name field could not
  take the focus, and the first typed letters would be lost.
- **Saving:** a change is shown at once and saved about one second later. Leaving the page saves immediately,
  including a name that is still being typed. Every opened map has its own `MindmapSaver` and its own copy of what to save
  (`session.work`), so a save never depends on the resource (empty once the page closes) and never blocks the next map. A
  failed save is tried again five times, later and later, and the user is told once.
- **A version from the database is taken over only while nothing is waiting to be saved.** If two people edit at once, the
  last save wins.
- **Folding** is stored for everyone if the user may edit; a reader folds only for themselves. The central topic never folds.
- **Limits:** 1000 topics and about 900 kB per map. The store refuses the change with a message.
- **Links** are web addresses (`isTopicLink`) and open through `getSafeLinkUrl`. Paths inside the app are refused.
- **Keyboard:** every action has a key (`mindmap-keys.ts`). Escape drops the selection, then Tab moves on to the buttons.

## Access

The author and content managers edit; everybody with the role in `visibility` may view (`firestore.rules`, `/mindmaps`;
cases M1 to M11 in `scripts/drawing-rules-matrix.mjs`). The list is for privileged users, a map opens by link.
