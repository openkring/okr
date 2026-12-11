import { describe, expect, it } from 'vitest';
import { AVATAR_INFO_SHAPE, GroupModel } from '@okr/shared-models';

import {
  NEWSLETTER_NAME_LENGTH, NEWSLETTER_SUBTITLE_LENGTH, newNewsletter, newsletterScopeOptions, newsletterValidations, toNewsletterDraft,
} from './newsletter.validations';

function nl(fields: Partial<GroupModel> = {}): GroupModel {
  return { ...newNewsletter('scs'), okey: 'n1', name: 'Vereinsnews', ...fields } as GroupModel;
}

describe('newsletterValidations', () => {
  it('accepts a complete org newsletter', () => {
    expect(newsletterValidations(nl()).isValid()).toBe(true);
  });
  it('requires a name', () => {
    expect(newsletterValidations(nl({ name: '' })).getErrors('name').length).toBeGreaterThan(0);
  });
  it('caps name and description at the constants the form binds', () => {
    expect(newsletterValidations(nl({ name: 'x'.repeat(NEWSLETTER_NAME_LENGTH + 1) })).getErrors('name').length).toBeGreaterThan(0);
    expect(newsletterValidations(nl({ subTitle: 'x'.repeat(NEWSLETTER_SUBTITLE_LENGTH + 1) })).getErrors('subTitle').length).toBeGreaterThan(0);
    expect(newsletterValidations(nl({ subTitle: 'x'.repeat(NEWSLETTER_SUBTITLE_LENGTH) })).isValid()).toBe(true);
  });
  it('refuses the group scope on a newsletter the tenant owns', () => {
    expect(newsletterValidations(nl({ newsletterScope: 'group' })).getErrors('newsletterScope').length).toBeGreaterThan(0);
  });
  it('allows the group scope on a group newsletter', () => {
    expect(newsletterValidations(nl({ newsletterScope: 'group', parentModelType: 'group', parentKey: 'g1' })).isValid()).toBe(true);
  });
  it('reads a legacy newsletter without a scope as valid', () => {
    expect(newsletterValidations(nl({ newsletterScope: undefined as unknown as GroupModel['newsletterScope'] })).isValid()).toBe(true);
  });
});

describe('newsletterScopeOptions', () => {
  it('offers the group scope only for a group newsletter', () => {
    expect(newsletterScopeOptions('org')).toEqual(['tenant', 'public']);
    expect(newsletterScopeOptions('group')).toEqual(['group', 'tenant', 'public']);
  });
});

describe('newNewsletter', () => {
  it('is an org newsletter of the tenant, tenant-wide, without a key', () => {
    const n = newNewsletter('scs');
    expect(n.kind).toBe('newsletter');
    expect(n.okey).toBe('');
    expect(n.parentModelType).toBe('org');
    expect(n.parentKey).toBe('scs');
    expect(n.newsletterScope).toBe('tenant');
    expect(n.hasChat).toBe(false);
  });
});

describe('toNewsletterDraft', () => {
  it('always carries the admins, so an update never wipes them', () => {
    const admin = { ...AVATAR_INFO_SHAPE, key: 'p1', modelType: 'person' } as GroupModel['admins'][number];
    expect(toNewsletterDraft(nl({ admins: [admin], subTitle: 'Neues' }))).toEqual({
      okey: 'n1', name: 'Vereinsnews', subTitle: 'Neues', newsletterScope: 'tenant', admins: [admin],
    });
  });
  it('sends no okey for a new newsletter and coalesces legacy fields', () => {
    const draft = toNewsletterDraft(nl({ okey: '', subTitle: undefined as unknown as string, admins: undefined as unknown as [] }));
    expect(draft.okey).toBeUndefined();
    expect(draft.subTitle).toBe('');
    expect(draft.admins).toEqual([]);
  });
});
