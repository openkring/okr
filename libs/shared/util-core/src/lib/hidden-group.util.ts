/** The reserved, hidden groups every tenant owns: all members, and the support room. */
export type HiddenGroupKind = 'all' | 'support';

const HIDDEN_GROUP_KINDS: readonly HiddenGroupKind[] = ['all', 'support'];

/** The reserved group key of a tenant, e.g. `scs_all`, `scs_support`. */
export function hiddenGroupKey(tenantId: string, kind: HiddenGroupKind): string {
  return `${tenantId}_${kind}`;
}

/** True when `key` is one of the reserved hidden-group keys of `tenantId`. */
export function isHiddenGroupKey(key: string | undefined, tenantId: string): boolean {
  if (!key) return false;
  return HIDDEN_GROUP_KINDS.some(kind => hiddenGroupKey(tenantId, kind) === key);
}

/** The groups that are not a hidden group of `tenantId`. */
export function visibleGroups<T extends { okey?: string }>(groups: T[], tenantId: string): T[] {
  return groups.filter(g => !isHiddenGroupKey(g.okey, tenantId));
}
