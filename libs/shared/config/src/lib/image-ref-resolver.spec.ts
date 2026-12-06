import { describe, expect, it } from 'vitest';

import { ImageRefResolver, lookupImageUrl, resolveImageUrl } from './image-ref-resolver';

const resolver: ImageRefResolver = { resolve: (url) => (url.startsWith('avatar:') ? 'tenant/scs/person/p1/avatar/a.jpg' : url) };

describe('resolveImageUrl', () => {
  it('resolves a reference through the resolver', () =>
    expect(resolveImageUrl(resolver, 'avatar:person.p1')).toBe('tenant/scs/person/p1/avatar/a.jpg'));
  it('passes a plain path through', () => expect(resolveImageUrl(resolver, 'tenant/scs/a.jpg')).toBe('tenant/scs/a.jpg'));
  it('returns the raw url without a resolver', () => {
    expect(resolveImageUrl(null, 'avatar:person.p1')).toBe('avatar:person.p1');
    expect(resolveImageUrl(undefined, 'icon:star')).toBe('icon:star');
  });
  it('treats a missing url as empty', () => expect(resolveImageUrl(resolver, undefined)).toBe(''));
});

describe('lookupImageUrl (1.200)', () => {
  it('awaits the resolver lookup when it offers one', async () => {
    const fresh: ImageRefResolver = { resolve: () => 'logo/icons/person.svg', lookup: async () => 'tenant/scs/person/p1/avatar/a.jpg' };
    expect(await lookupImageUrl(fresh, 'avatar:person.p1')).toBe('tenant/scs/person/p1/avatar/a.jpg');
  });
  it('falls back to resolve without a lookup, and to the raw url without a resolver', async () => {
    expect(await lookupImageUrl(resolver, 'avatar:person.p1')).toBe('tenant/scs/person/p1/avatar/a.jpg');
    expect(await lookupImageUrl(null, 'icon:star')).toBe('icon:star');
  });
  it('falls back to resolve when the lookup fails', async () => {
    const failing: ImageRefResolver = { resolve: () => 'logo/icons/person.svg', lookup: () => Promise.reject(new Error('offline')) };
    expect(await lookupImageUrl(failing, 'avatar:person.p1')).toBe('logo/icons/person.svg');
  });
});
