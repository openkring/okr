import { enforce, staticSuite, test } from 'vest';

import { GroupModel, NewsletterScope } from '@okr/shared-models';
import { newsletterInvariantErrors, newsletterScopeOf, stringValidations } from '@okr/shared-util-core';
import { asNewsletterGroup } from '@okr/subject-group-util';

/** The name cap of the newsletter form (the server `saveNewsletter` allows more). */
export const NEWSLETTER_NAME_LENGTH = 100;
/** The description cap: the server `saveNewsletter` refuses a longer `subTitle`. */
export const NEWSLETTER_SUBTITLE_LENGTH = 2000;

/** The editable fields of a newsletter, as `saveNewsletter` takes them (no `okey` creates one). */
export type NewsletterDraftFields = Pick<GroupModel, 'name' | 'subTitle' | 'newsletterScope' | 'admins'> & { okey?: string };

/**
 * The newsletter form (spec 1.213 §5.3): name, description, scope. The owner is fixed; the scope
 * `group` needs a group as owner (§5.1). Vest messages are i18n keys.
 */
export const newsletterValidations = staticSuite((model: GroupModel) => {
  stringValidations('name', model.name, NEWSLETTER_NAME_LENGTH, 1, true);
  // legacy newsletters may lack the description: read as ''
  stringValidations('subTitle', model.subTitle ?? '', NEWSLETTER_SUBTITLE_LENGTH);
  test('newsletterScope', '@relationship/newsletter/feature.validation.scope_group', () => {
    enforce(newsletterInvariantErrors(model).includes('scopeGroupNeedsGroupParent')).isFalsy();
  });
  test('newsletterScope', '@relationship/newsletter/feature.validation.scope_invalid', () => {
    enforce(['group', 'tenant', 'public'].includes(newsletterScopeOf(model))).isTruthy();
  });
});

/** The scopes a newsletter may take: `group` only when a group owns it. */
export function newsletterScopeOptions(parentModelType: GroupModel['parentModelType'] | undefined): NewsletterScope[] {
  return parentModelType === 'group' ? ['group', 'tenant', 'public'] : ['tenant', 'public'];
}

/** A new org newsletter of the tenant (the server fixes the owner to the tenant org again). */
export function newNewsletter(tenantId: string): GroupModel {
  return {
    ...asNewsletterGroup(new GroupModel(tenantId)),
    okey: '',
    name: '',
    subTitle: '',
    newsletterScope: 'tenant',
    parentModelType: 'org',
    parentKey: tenantId,
    admins: [],
  };
}

/**
 * What `saveNewsletter` gets from an edited newsletter. The admins always travel along: the server
 * replaces them with what it receives, so leaving them out would remove every admin.
 */
export function toNewsletterDraft(nl: GroupModel): NewsletterDraftFields {
  const draft: NewsletterDraftFields = {
    name: (nl.name ?? '').trim(),
    subTitle: nl.subTitle ?? '',
    newsletterScope: newsletterScopeOf(nl),
    admins: nl.admins ?? [],
  };
  return nl.okey ? { okey: nl.okey, ...draft } : draft;
}
