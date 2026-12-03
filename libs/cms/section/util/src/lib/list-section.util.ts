import type { AvatarInfo, GroupModel, ListConfig, ListItemModel } from '@okr/shared-models';

/** max length of an entry text; the Firestore rules for listItems enforce the same cap */
export const LIST_ITEM_NAME_LENGTH = 200;

/**
 * ListItemModel.index is typed string (DEFAULT_INDEX = ''), but entries are ordered numerically:
 * a string compare would put '10' before '2'. Missing or non-numeric values count as 0.
 */
function rank(item: ListItemModel): number {
  const n = Number(item.index);
  return Number.isFinite(n) ? n : 0;
}

/** Splits a list into open entries (by index, then name) and done entries (most recently ticked first). */
export function sortListItems(items: ListItemModel[]): { open: ListItemModel[]; done: ListItemModel[] } {
  const open = items
    .filter(i => !i.completedAt)
    .sort((a, b) => rank(a) - rank(b) || (a.name ?? '').localeCompare(b.name ?? ''));
  const done = items
    .filter(i => !!i.completedAt)
    .sort((a, b) => b.completedAt.localeCompare(a.completedAt));
  return { open, done };
}

/** The index for a new entry: after the last open one (0 for an empty list). */
export function nextListIndex(items: ListItemModel[]): number {
  const open = items.filter(i => !i.completedAt);
  return open.length === 0 ? 0 : Math.max(...open.map(rank)) + 1;
}

/** The fields that change when an entry is ticked or unticked. `undefined` = remove the field (service). */
export function toggleListItemPatch(
  item: ListItemModel,
  by: AvatarInfo,
  now: string,
): Pick<ListItemModel, 'completedAt' | 'completedBy'> {
  return item.completedAt
    ? { completedAt: '', completedBy: undefined }
    : { completedAt: now, completedBy: by };
}

/**
 * Whether the caller may use the list. Mirrors `listMember` in firestore.rules: privileged users,
 * a list open to the tenant (groupKey ''), or a person in the group's memberKeys / adminKeys.
 * Legacy groups may lack the key arrays.
 */
export function canUseList(
  config: ListConfig,
  group: Pick<GroupModel, 'memberKeys' | 'adminKeys'> | undefined,
  personKey: string,
  isPrivileged: boolean,
): boolean {
  if (isPrivileged || (config.groupKey ?? '') === '') return true;
  if (!personKey || !group) return false;
  return (group.memberKeys ?? []).includes(personKey) || (group.adminKeys ?? []).includes(personKey);
}
