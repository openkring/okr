import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ENV } from '@okr/shared-config';

vi.mock('./avatar.service', () => ({ AvatarService: class AvatarService {} }));

import { AvatarImageRefResolver } from './avatar-image-ref.resolver';
import { AvatarService } from './avatar.service';

const CACHE: Record<string, string> = { 'person.k': 'tenant/scs/avatars/k.jpg' };

describe('AvatarImageRefResolver', () => {
  let resolver: AvatarImageRefResolver;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        { provide: ENV, useValue: { services: { imgixBaseUrl: 'https://img.test' } } },
        { provide: AvatarService, useValue: { getCachedStoragePath: (key: string) => CACHE[key] ?? null } },
      ],
    });
    resolver = TestBed.inject(AvatarImageRefResolver);
  });

  it('resolves a cached avatar to its storage path', () => {
    expect(resolver.resolve('avatar:person.k')).toBe('tenant/scs/avatars/k.jpg');
  });

  it('falls back to the person icon when the avatar is not cached', () => {
    expect(resolver.resolve('avatar:person.unknown')).toBe('logo/icons/person.svg');
  });

  it('falls back to the org icon for an uncached org avatar', () => {
    expect(resolver.resolve('avatar:org.x')).toBe('logo/icons/org.svg');
  });

  it('resolves an icon reference to the icon url', () => {
    expect(resolver.resolve('icon:sailing')).toBe('https://img.test/logo/icons/sailing.svg');
  });

  it('leaves a storage path, an http url and an empty url unchanged', () => {
    expect(resolver.resolve('tenant/scs/a.jpg')).toBe('tenant/scs/a.jpg');
    expect(resolver.resolve('https://x.test/a.jpg')).toBe('https://x.test/a.jpg');
    expect(resolver.resolve('')).toBe('');
  });
});
