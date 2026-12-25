/**
 * Support and Notfall rooms notify also while a member has the source `chat` switched off in-app
 * (spec 1.241 §8, owner's decision 2026-12-25). One rule for the push gateway and for the badge of
 * the open app: if the two differed, they would keep overwriting each other's count.
 */
const ALWAYS_NOTIFIED_GROUPS = ['support', 'notfall'] as const;

/**
 * Whether the room behind a canonical-alias localpart belongs to the support or Notfall group of
 * `tenantId`: the shared room (`group_<okey>`) and every private room between one person and the
 * group (`ask_<okey>_<person>`), which is what support always uses. The group's okey is `<tenant>_support` or,
 * for older groups, just `support`.
 *
 * A person key may itself contain `_`, so a group called `notfall_intern` in ask mode matches too:
 * one notification too many is better than a lost one.
 *
 * Broader than `isProtectedRoomAlias` (mute and hide), which only knows the shared rooms.
 */
export function isAlwaysNotifiedRoomAlias(aliasLocalpart: string, tenantId: string): boolean {
  const alias = aliasLocalpart.toLowerCase();
  const tenant = tenantId.toLowerCase();
  return ALWAYS_NOTIFIED_GROUPS
    .flatMap((group) => (tenant ? [group, `${tenant}_${group}`] : [group]))
    .some((okey) => alias === okey || alias === `group_${okey}` || alias.startsWith(`ask_${okey}_`));
}
