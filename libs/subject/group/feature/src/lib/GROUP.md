# Group Domain

## Overview

`GroupModel` represents a named collection of persons (members), typically belonging to an organization. Groups support an optional set of collaborative features: content page, chat room, calendar, tasks, and file storage. A group can be administered by a designated group admin person.

Groups are displayed in `GroupList` and explored in detail via `GroupViewPage`, which uses a segmented tab layout to switch between the group's features.

## Firestore Collection

Collection name: `groups`

## Field Semantics

| Field | Type | Description |
|---|---|---|
| `okey` | string | Firestore document ID; user-defined on creation — must be unique; stripped on write, re-attached on read |
| `tenants` | string[] | Multi-tenancy isolation; queries always filter by tenantId |
| `name` | string | Human-readable group name |
| `notes` | string | Free-text notes |
| `tags` | string | Space-separated chip tags for filtering |
| `icon` | string | Icon name (default: `'group'`) |
| `isArchived` | boolean | Soft-delete flag |
| `index` | string | Search index string |
| `hasContent` | boolean | Group has a CMS content page (page id = group okey + `_content`) |
| `hasChat` | boolean | Group has a Matrix chat room (section id = group okey + `_chat`) |
| `hasCalendar` | boolean | Group has a calendar (calendar id = group okey) |
| `hasTasks` | boolean | Group has a task list (task id = group okey) |
| `hasFiles` | boolean | Group has a file folder (root path: `groups/<okey>`) |
| `filesFolder` | string | Storage folder key for files (set to `okey` when `hasFiles = true`) |
| `hasMembers` | boolean | Group has a members list |
| `admins` | AvatarInfo[] | Ordered list of group admin persons. The first element (`admins[0]`) is the main contact. Use `getMainContact(group)` and `isAdminMember(group, personKey)` from `@okr/subject-group-util`. |
| `parentKey` | string | Key of the parent org or group |
| `parentName` | string | Name of the parent org or group |
| `parentModelType` | `'org'` \| `'group'` | Type of the parent |
| `visibility` | string | Comma-separated `RoleName` list (e.g. `'registered,privileged'`). Users who have **any** of these roles can access the group's calendar and chat even without being a member. Empty string (default) means members-only access. |
| `notifyType` | `'memberOnly'` \| `'membersAndMatchingVisibility'` | Controls who receives chat notifications. `'memberOnly'` (default): only registered group members. `'membersAndMatchingVisibility'`: members plus all users whose roles match `visibility`. Computed by `shouldNotifyUser` — currently unused, notification scope is Matrix room membership. |
| `chatMode` | `'shared'` \| `'ask'` | What a NON-member gets when opening the group chat. `'shared'` (default): joined into the group room, reads everything. `'ask'`: their own room with the whole group (`#ask_<groupOkey>_<personKey>`) — for groups everyone must reach but whose requests are confidential (Notfall, Support, Vorstand). See the `matrix-chat` skill. |

## Related Collections Created on Group Creation

When a new group is created, the store automatically provisions:

| Collection | Document key | Purpose |
|---|---|---|
| `calendars` | `<groupOkey>` | Group calendar |
| `sections` | `g-<groupOkey>` | Default article section for the content page |
| `sections` | `<groupOkey>_chat` | Chat section |
| `pages` | `<groupOkey>_content` | Content page linking to the article section |
| `pages` | `<groupOkey>_chat` | Chat page linking to the chat section |
| Matrix room | — | Matrix group chat room via `MatrixChatService` |

## Store: `GroupStore`

NgRx Signal Store (`@ngrx/signals`). Provided at the component level.

### State

| Property | Type | Description |
|---|---|---|
| `searchTerm` | string | Free-text filter against `index` |
| `selectedTag` | string | Tag chip filter |
| `groupKey` | string \| undefined | Key of the currently selected/viewed group |
| `selectedSegment` | string \| undefined | Active tab in `GroupViewPage` (default: `'content'`) |

### Key Methods

| Method | Description |
|---|---|
| `setGroupKey(key)` | Loads a single group by key |
| `setSelectedSegment(segment)` | Switches the active view segment |
| `add(readOnly)` | Opens `GroupEditModal` to create a new group; provisions all related resources on confirm |
| `edit(group, readOnly)` | Opens `GroupEditModal` for an existing group |
| `view(group)` | Navigates to `/group-view/<groupKey>` |
| `delete(group, readOnly)` | Confirms then deletes the group |
| `save(group)` | Persists a group without modal |
| `saveAvatar(photo)` | Uploads a group avatar image |
| `addMember()` | Opens `PersonSelectModal` and creates a `MembershipModel` |
| `createGroupPage(group, postfix, name, sectionId)` | Creates a CMS page for the group |
| `createGroupCalendar(group)` | Creates a `CalendarModel` for the group |

## Components

| Component | Description |
|---|---|
| `GroupList` | List with search/tag filters; shows member avatars; actions via ActionSheet (show, edit, delete, addPage); requires `'memberAdmin'` role for write actions |
| `GroupEditModal` | Ionic modal; hosts `GroupForm`; supports selecting mainContact and admin persons via `PersonSelectModal` |
| `GroupViewPage` | Full-page view with segmented tabs: content, chat, calendar, tasks, files, members, newsletter (the group's own, `hasNewsletter` + newsletter block, spec 1.213 §5.4); resets `PageStore.pageId` on Ionic back-navigation via `ionViewWillEnter` |

## Segments in `GroupViewPage`

| Segment | Component | Visibility |
|---|---|---|
| `content` | `PageDispatcher` (page: `<id>_content`) | when `hasContent` |
| `chat` | `PageDispatcher` (page: `<id>_chat`) | when `hasChat` |
| `calendar` | `CalEventList` | when `hasCalendar` |
| `tasks` | `TaskList` | when `hasTasks` |
| `files` | `DocumentList` (folder: `f:<id>`) | when `hasFiles` |
| `members` | `MembershipList` | when `hasMembers` |

## Injection Token: `GROUP_EDIT_MODAL`

`GroupEditModal` is also consumed by `cms-section-feature` (OrgchartSection, ContextDiagramSection) to let users edit groups directly from diagrams. To avoid a circular library dependency (`cms-section-feature` → `subject-group-feature` → `cms-page-feature` → `cms-section-feature`), the component is not imported directly there.

Instead, an `InjectionToken<GroupEditModalLoader>` called `GROUP_EDIT_MODAL` is defined in `@okr/subject-group-ui` (a lower-level lib that both sides can depend on). The consuming stores inject the token, `await` the loader, and pass the resolved component as `component` to Ionic's `ModalController.create()`. The provider is a lazy loader rather than the component itself (spec 1.49, Task 5d) so that `subject-group-feature` — and the modal's own dependency weight — stays out of every app's eager bundle:

```typescript
{ provide: GROUP_EDIT_MODAL, useValue: () => import('@okr/subject-group-feature').then(m => m.GroupEditModal) }
```

Any future feature lib that needs to open the group edit modal across a dependency boundary should follow the same pattern.

## Authorization

- List / view: any authenticated user
- Edit / create / delete: requires `'memberAdmin'` or `'admin'` role
- Add page: requires `'admin'` role

## Group Admin Elevation

Users listed in `group.admins` receive elevated edit permissions within their group's view, equivalent to `contentAdmin` for that group's content. This is scoped strictly to the group they administer.

### How it works

`GroupViewPage` computes `isGroupAdmin` from the currently loaded group and the current user's `personKey`:

```typescript
protected isGroupAdmin = computed(() =>
  isAdminMember(this.group(), this.currentUser()?.personKey)
);
```

`this.group()` is the group loaded for this specific view (via `groupStore.setGroupKey(groupKey)`), so `isGroupAdmin` is only `true` when the user is in the `admins` array of the exact group being viewed.

This flag is passed as `[groupAdmin]="isGroupAdmin()"` to every child component in the view:

| Component | Effect |
|---|---|
| `PageDispatcher` → `ContentPage` | Shows context menu; enables edit mode; section actions available |
| `CalEventList` | `canChange()` returns `true` |
| `TaskList` | `readOnly` becomes `false` |
| `DocumentList` | `readOnly` becomes `false` |
| `MembershipList` | Uses `isAdminMember` directly via the `group` input |

### `forceVisible` in `Menu`

The context menu items for the content page (e.g. `c-contentpage`) have `roleNeeded: 'contentAdmin'` in the database. Group admins do not hold that role, so the items would normally be hidden.

`ContentPage` passes `[forceVisible]="groupAdmin()"` to `bk-menu`. When `forceVisible` is `true`, `Menu` bypasses the `roleNeeded` check and renders all items. The flag propagates through recursive sub-menu renders automatically.

The `roleNeeded: 'contentAdmin'` configuration in the database does **not** need to change — it continues to protect the menu from regular users. Group admins get access only via the scoped `forceVisible` flag, which is only ever `true` inside `GroupViewPage` for the group the user actually administers.
