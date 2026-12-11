import type { GroupModel, NewsletterScope } from '@okr/shared-models';
import { groupNewsletterKey, newsletterScopeOf } from '@okr/shared-util-core';

/** What happened to a group membership. */
export type MembershipNewsletterEvent = 'add' | 'end';

/** The newsletter question to put to the group admin after a membership change. */
export interface MembershipNewsletterQuestion {
  newsletterKey: string;
  newsletterName: string;
  scope: NewsletterScope;
}

/**
 * Whether a membership change in `group` calls for the «auch für den Newsletter anmelden/abmelden?» question
 * (spec 1.213 §5.5). `newsletter` is the group's newsletter doc, `undefined` when it could not be read.
 *
 * - The group must offer its own newsletter (`hasNewsletter`), the newsletter block must be on and the
 *   newsletter doc must exist and not be archived.
 * - On `add` every scope is asked. On `end` only `tenant`/`public`: the server ends a `group`-scope
 *   subscription together with the membership.
 */
export function newsletterQuestionFor(
  group: Pick<GroupModel, 'okey' | 'hasNewsletter'> | undefined,
  newsletter: Pick<GroupModel, 'name' | 'newsletterScope' | 'isArchived'> | undefined,
  event: MembershipNewsletterEvent,
  featureOn: boolean,
): MembershipNewsletterQuestion | undefined {
  if (!group?.okey || !(group.hasNewsletter ?? false) || !featureOn) return undefined;
  if (!newsletter || newsletter.isArchived) return undefined;
  const scope = newsletterScopeOf(newsletter);
  if (event === 'end' && scope === 'group') return undefined;
  return { newsletterKey: groupNewsletterKey(group.okey), newsletterName: newsletter.name, scope };
}
