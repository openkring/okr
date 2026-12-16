import { describe, expect, it } from 'vitest';

import { isImageSignature, signImageUrl } from './image-signature.util';

describe('image signature', () => {
  const url = 'https://a.org/logo.png';
  const signature = signImageUrl('secret', 't1', 'web1', url);

  it('accepts the picture it was made for', () => expect(isImageSignature(signature, 'secret', 't1', 'web1', url)).toBe(true));
  it('refuses another picture, web address, tenant or secret', () => {
    expect(isImageSignature(signature, 'secret', 't1', 'web1', 'https://b.org/x.png')).toBe(false);
    expect(isImageSignature(signature, 'secret', 't1', 'web2', url)).toBe(false);
    expect(isImageSignature(signature, 'secret', 't2', 'web1', url)).toBe(false);
    expect(isImageSignature(signature, 'other', 't1', 'web1', url)).toBe(false);
  });
  it.each([undefined, '', 'x', 3])('refuses %j', (given) => expect(isImageSignature(given, 'secret', 't1', 'web1', url)).toBe(false));
});
