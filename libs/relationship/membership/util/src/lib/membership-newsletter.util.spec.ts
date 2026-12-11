import { describe, expect, it } from 'vitest';
import { newsletterQuestionFor } from './membership-newsletter.util';

const group = { okey: 'g1', hasNewsletter: true };
const nl = (o: Record<string, unknown> = {}) => ({ name: 'Rundbrief', isArchived: false, newsletterScope: 'tenant' as const, ...o });

describe('newsletterQuestionFor', () => {
  it('asks on add for every scope', () => {
    for (const scope of ['group', 'tenant', 'public'] as const) {
      expect(newsletterQuestionFor(group, nl({ newsletterScope: scope }), 'add', true))
        .toEqual({ newsletterKey: 'g1-newsletter', newsletterName: 'Rundbrief', scope });
    }
  });
  it('asks on end only for tenant and public', () => {
    expect(newsletterQuestionFor(group, nl({ newsletterScope: 'group' }), 'end', true)).toBeUndefined();
    expect(newsletterQuestionFor(group, nl({ newsletterScope: 'tenant' }), 'end', true)?.scope).toBe('tenant');
    expect(newsletterQuestionFor(group, nl({ newsletterScope: 'public' }), 'end', true)?.scope).toBe('public');
  });
  it('reads a missing scope as tenant', () => {
    expect(newsletterQuestionFor(group, nl({ newsletterScope: undefined }), 'end', true)?.scope).toBe('tenant');
  });
  it('does not ask without hasNewsletter, block, doc or when archived', () => {
    expect(newsletterQuestionFor({ okey: 'g1' }, nl(), 'add', true)).toBeUndefined();
    expect(newsletterQuestionFor({ okey: 'g1', hasNewsletter: false }, nl(), 'add', true)).toBeUndefined();
    expect(newsletterQuestionFor(group, nl(), 'add', false)).toBeUndefined();
    expect(newsletterQuestionFor(group, undefined, 'add', true)).toBeUndefined();
    expect(newsletterQuestionFor(group, nl({ isArchived: true }), 'add', true)).toBeUndefined();
    expect(newsletterQuestionFor(undefined, nl(), 'add', true)).toBeUndefined();
  });
});
