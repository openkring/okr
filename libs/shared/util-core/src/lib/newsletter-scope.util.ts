import type { GroupModel, NewsletterScope, Roles } from '@okr/shared-models';

export interface NewsletterViewer {
  personKey: string;
  roles: Roles;
  tenantId: string;
}

const MANAGER_ROLES = ['contentAdmin', 'memberAdmin', 'privileged', 'admin'] as const;

/** Reads the scope of a newsletter; legacy documents carry none and count as tenant-wide. */
export function newsletterScopeOf(g: Pick<GroupModel, 'newsletterScope'>): NewsletterScope {
  return g.newsletterScope ?? 'tenant';
}

/** Document key of the newsletter that belongs to a group. */
export function groupNewsletterKey(groupKey: string): string {
  return `${groupKey}-newsletter`;
}

export function isNewsletterVisibleTo(
  nl: GroupModel,
  viewer: NewsletterViewer,
  parentGroup?: Pick<GroupModel, 'memberKeys'>,
): boolean {
  if (nl.isArchived) return false;
  if (!nl.tenants?.includes(viewer.tenantId)) return false;
  if (newsletterScopeOf(nl) === 'group') {
    return !!parentGroup?.memberKeys?.includes(viewer.personKey);
  }
  return true;
}

export function canManageNewsletter(
  nl: GroupModel,
  viewer: NewsletterViewer,
  parentGroup?: Pick<GroupModel, 'admins' | 'adminKeys'>,
): boolean {
  if (MANAGER_ROLES.some((r) => viewer.roles?.[r])) return true;
  if (nl.adminKeys?.includes(viewer.personKey)) return true;
  return !!parentGroup?.adminKeys?.includes(viewer.personKey);
}

/** Returns error codes for an inconsistent newsletter; empty when valid. */
export function newsletterInvariantErrors(
  nl: Pick<GroupModel, 'kind' | 'newsletterScope' | 'parentModelType' | 'parentKey'>,
): string[] {
  const errors: string[] = [];
  if (newsletterScopeOf(nl) === 'group' && nl.parentModelType !== 'group') {
    errors.push('scopeGroupNeedsGroupParent');
  }
  if (!nl.parentKey) errors.push('missingParent');
  return errors;
}
