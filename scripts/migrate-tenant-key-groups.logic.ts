/**
 * Pure planning logic of the tenant-key-group migration (plan 2.174, task 7). No I/O: the runner
 * (`migrate-tenant-key-groups.mjs`) reads Firestore and Synapse, calls `planTenantKeyGroupMigration`
 * and applies the steps in order.
 *
 * Moves a tenant's club-chat room from the org group keyed by the tenant id (group `scs`) onto the
 * hidden group `<tenant>_all`, then retires the old group — without losing the room or its history.
 *
 * ORDER (do not reorder; the tests pin it):
 *   1. createHiddenGroup  the new group carries the old `matrixRoomId` — a room is NEVER created here
 *   2. moveAlias          add `#group_<t>_all`, then delete `#group_<t>`
 *   3. unlinkOldGroup     clear `matrixRoomId`, `hasChat: false` on the old group
 *   4. endMembership      end the old group's memberships (setCalendarOwner rides along before them)
 *   5. archiveGroup       `isArchived: true` — NEVER delete the group document: the delete trigger purges the room
 *   6. setSupportAsk      `<t>_support` gets `chatMode: 'ask'` (independent of 1–5)
 * Step 3 must precede step 5: the `chatCleanup` trigger (apps/functions/src/matrix-simple/group-chat-cleanup.ts)
 * reads `after?.matrixRoomId || before?.matrixRoomId` and clears the room's tenant marker on archive; with the
 * room id already cleared on the document it finds nothing to clear and the live room keeps its marker.
 *
 * Idempotent: each step is planned only while its effect is missing, so a re-run after a partial success
 * continues where it stopped, and a finished tenant yields only `report` steps.
 */
import { hiddenGroupKey } from '../libs/shared/util-core/src/lib/hidden-group.util';

export interface OldGroup {
  okey: string;
  name: string;
  matrixRoomId?: string;
  hasChat?: boolean;
  isArchived?: boolean;
  postPolicy?: string;
  notifyType?: string;
}

export interface HiddenGroupState { okey: string; matrixRoomId?: string; isArchived?: boolean; postPolicy?: string; notifyType?: string; }

export interface MigrationInput {
  tenantId: string;
  /** Matrix server name, the part after the colon of an alias (`bkchat.etke.host`). */
  serverName: string;
  /** StoreDate (yyyyMMdd): a membership ended today is no longer active (`isActiveMembership`). */
  today: string;
  /** The org group keyed by the tenant id; undefined when it does not exist (any more). */
  orgGroup: OldGroup | undefined;
  /** `<tenant>_all` as it stands; undefined = not created yet. */
  hiddenGroup?: HiddenGroupState;
  /** `<tenant>_support` when it exists: it becomes a hidden group by key alone, and support is always `ask`. */
  supportGroup?: { okey: string; name?: string; chatMode?: string; isArchived?: boolean };
  /** What the two aliases resolve to on the homeserver (undefined = not set). Absent = unknown, assume both steps needed. */
  aliases?: { all: string | undefined; old: string | undefined };
  /** Display name of the moved room, for the dry-run report. */
  roomName?: string;
  calendars: { okey: string; owner: string }[];
  /** Person memberships of the old group (orgKey == tenant, orgModelType 'group'). */
  memberships: { okey: string; memberKey: string; dateOfExit?: string; isArchived?: boolean; relLog?: string }[];
  pages: { okey: string }[];
  sections: { okey: string; name?: string }[];
  menuItems: { okey: string; name?: string; url?: string }[];
  albumSections: { okey: string; name?: string }[];
}

export type ReportLevel = 'info' | 'check' | 'blocker';

export type Step =
  | { kind: 'createHiddenGroup'; groupKey: string; doc: Record<string, unknown> }
  | { kind: 'updateHiddenGroup'; groupKey: string; matrixRoomId: string; hasChat: true; postPolicy: string; notifyType: string }
  | { kind: 'moveAlias'; roomId: string; add?: string; remove?: string }
  | { kind: 'unlinkOldGroup'; groupKey: string }
  | { kind: 'setCalendarOwner'; calendarKey: string; owner: string }
  | { kind: 'endMembership'; membershipKey: string; memberKey: string; dateOfExit: string; relLog: string; relIsLast: true }
  | { kind: 'archiveGroup'; groupKey: string }
  | { kind: 'setSupportAsk'; groupKey: string; chatMode: 'ask' }
  | { kind: 'report'; level: ReportLevel; text: string };

/** Same sanitising as `groupRoomAliasLocalpart` (apps/functions/src/matrix-simple/shared.ts). */
export function groupAlias(groupKey: string, serverName: string): string {
  return `#group_${groupKey.toLowerCase().replace(/[^a-z0-9._~-]/g, '_')}:${serverName}`;
}

export interface Policies { postPolicy: string; notifyType: string; }

/**
 * What the room keeps across the move: the stricter postPolicy ('privileged' wins if either group has it, or
 * post-policy-sync would re-open an announcement room) and the hidden group's own notifyType, else the old one's.
 */
export function resolvePolicies(old: OldGroup | undefined, hidden: HiddenGroupState | undefined): Policies {
  return {
    postPolicy: old?.postPolicy === 'privileged' || hidden?.postPolicy === 'privileged' ? 'privileged' : 'all',
    notifyType: hidden?.notifyType || old?.notifyType || 'memberOnly',
  };
}

/**
 * The group document of `<tenant>_all`, mirroring `newHiddenGroup` (libs/tenant/feature/src/lib/feature-picker.util.ts)
 * on top of the `GroupModel` defaults (libs/shared/models): chat only, visible to every registered user. The
 * `okey` is the document id and is not stored as a field.
 */
function hiddenGroupDoc(tenantId: string, name: string, matrixRoomId: string, policies: Policies): Record<string, unknown> {
  return {
    name, kind: 'group', notes: '', tags: '', icon: 'group', subTitle: '', color: '',
    hasContent: false, hasChat: true, hasCalendar: false, hasTasks: false, hasFiles: false, filesFolder: '', hasMembers: true,
    email: '', hasManagedAlias: false, matrixRoomId,
    admins: [], adminKeys: [], memberKeys: [],
    parentKey: '', parentName: '', parentModelType: 'org',
    visibility: 'registered', notifyType: policies.notifyType, chatMode: 'shared', postPolicy: policies.postPolicy,
    sourceGroupKeys: [], joinMode: 'optOut', allowReplyAll: false, newsletterScope: 'tenant', hasNewsletter: false,
    tenants: [tenantId], isArchived: false, index: '',
  };
}

/** Same format as `getRelLogEntry` (libs/relationship/membership/util): `<date>:<category>` appended to the prior log. */
export function relLogEntry(date: string, category: string, priorRelLog?: string): string {
  const entry = `${date}:${category}`;
  return priorRelLog ? `${priorRelLog},${entry}` : entry;
}

const report = (level: ReportLevel, text: string): Step => ({ kind: 'report', level, text });

/** Rooms from a Synapse `rooms?search_term=` answer whose name is exactly `name` — what `resolveGroupRoom` step 3 would match. */
export function roomsNamedExactly<T extends { name?: string | null }>(rooms: T[], name: string): T[] {
  return rooms.filter(r => r.name === name);
}

export function planTenantKeyGroupMigration(input: MigrationInput): Step[] {
  const { tenantId, serverName, today, orgGroup, hiddenGroup, aliases } = input;
  const allKey = hiddenGroupKey(tenantId, 'all');
  const oldKey = tenantId;

  // ------------------------------------------------------------------ inventory (no write)
  const inventory: Step[] = [];
  const room = orgGroup?.matrixRoomId?.trim() || hiddenGroup?.matrixRoomId?.trim() || '';
  inventory.push(report('info', room
    ? `room ${room}${input.roomName ? ` «${input.roomName}»` : ''} moves from group ${oldKey} to ${allKey}`
    : `group ${oldKey} has no chat room — ${allKey} is created without one (nothing to move)`));
  for (const p of input.pages) {
    if (p.okey === `${tenantId}_content`) inventory.push(report('info', `page ${p.okey}: stays an ordinary page`));
    else if (p.okey === `${tenantId}_chat`) inventory.push(report('check', `page ${p.okey}: goes when only the group view used it — check`));
  }
  for (const s of input.sections) {
    if (s.okey === `g-${tenantId}`) inventory.push(report('check', `sections/${s.okey}: goes when only the group view used it — check`));
  }
  for (const m of input.menuItems) {
    if (new RegExp(`/group-view/${tenantId}(?:[/?#]|$)`).test(m.url ?? '')) {
      inventory.push(report('check', `menu item ${m.okey}${m.name ? ` «${m.name}»` : ''} → ${m.url}: points at the retired group — check`));
    }
  }
  for (const a of input.albumSections) {
    inventory.push(report('info', `album section ${a.okey}${a.name ? ` «${a.name}»` : ''}: keeps its folder a_${tenantId}`));
  }
  if (input.supportGroup) {
    inventory.push(report('info', `group ${input.supportGroup.okey}: becomes a hidden group by its key (no change to the document)`));
  }
  if (orgGroup?.isArchived && orgGroup.matrixRoomId) {
    inventory.push(report('check', `group ${oldKey} is archived but still carries a room id: chatCleanup may already have cleared the room's tenant marker — verify it`));
  }

  // ------------------------------------------------------------------ blockers (no write at all)
  const blockers: Step[] = [];
  if (hiddenGroup?.isArchived) {
    blockers.push(report('blocker', `${allKey} exists but is archived (the club chat was switched off) — decide by hand`));
  }
  const oldRoom = orgGroup?.matrixRoomId?.trim() || '';
  const newRoom = hiddenGroup?.matrixRoomId?.trim() || '';
  if (oldRoom && newRoom && oldRoom !== newRoom) {
    blockers.push(report('blocker', `${allKey} already holds room ${newRoom}, group ${oldKey} holds ${oldRoom} — decide by hand`));
  }
  if (room && aliases?.all && aliases.all !== room) {
    blockers.push(report('blocker', `${groupAlias(allKey, serverName)} already points at ${aliases.all}, not at ${room} — decide by hand`));
  }
  if (blockers.length) return [...inventory, ...blockers];

  // ------------------------------------------------------------------ the five steps, in order
  const steps: Step[] = [];

  if (!hiddenGroup) {
    steps.push({ kind: 'createHiddenGroup', groupKey: allKey, doc: hiddenGroupDoc(tenantId, orgGroup?.name?.trim() || allKey, room, resolvePolicies(orgGroup, undefined)) });
  }

  // `<t>_all` exists without the room (the club-chat switch was turned on before the migration): link it,
  // or the unlink step below would leave the room attached to no group.
  if (hiddenGroup && !newRoom && oldRoom) {
    steps.push({ kind: 'updateHiddenGroup', groupKey: allKey, matrixRoomId: oldRoom, hasChat: true, ...resolvePolicies(orgGroup, hiddenGroup) });
  }

  if (room) {
    const newAlias = groupAlias(allKey, serverName);
    const oldAlias = groupAlias(oldKey, serverName);
    const add = aliases && aliases.all === room ? undefined : newAlias;
    let remove: string | undefined;
    if (!aliases || aliases.old === room) remove = oldAlias;
    else if (aliases.old) steps.push(report('check', `${oldAlias} points at another room (${aliases.old}) — left alone`));
    if (add || remove) steps.push({ kind: 'moveAlias', roomId: room, add, remove });
  }

  if (orgGroup && (orgGroup.matrixRoomId?.trim() || orgGroup.hasChat !== false)) {
    steps.push({ kind: 'unlinkOldGroup', groupKey: oldKey });
  }

  for (const c of input.calendars) {
    if (c.owner === `group.${tenantId}`) steps.push({ kind: 'setCalendarOwner', calendarKey: c.okey, owner: `org.${tenantId}` });
  }

  for (const m of input.memberships) {
    const exit = m.dateOfExit ?? '';
    const active = !m.isArchived && (exit === '' || exit > today);
    // relLog / relIsLast: as MembershipService.endMembershipByDate
    if (active) steps.push({ kind: 'endMembership', membershipKey: m.okey, memberKey: m.memberKey, dateOfExit: today, relLog: relLogEntry(today, 'X', m.relLog), relIsLast: true });
  }

  if (orgGroup && !orgGroup.isArchived) steps.push({ kind: 'archiveGroup', groupKey: oldKey });

  // Support is always `ask`. An older support group without the field runs as `shared`; the `chatMode` trigger
  // removes everyone but its team from the old room once the mode switches.
  const support = input.supportGroup;
  if (support && !support.isArchived && support.chatMode !== 'ask') {
    steps.push({ kind: 'setSupportAsk', groupKey: support.okey, chatMode: 'ask' });
  }

  return [...inventory, ...steps];
}
