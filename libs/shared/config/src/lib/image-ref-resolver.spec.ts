import { describe, expect, it } from 'vitest';

import { ImageRefResolver, resolveImageUrl } from './image-ref-resolver';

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
