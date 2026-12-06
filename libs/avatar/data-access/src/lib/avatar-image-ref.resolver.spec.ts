import { computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ENV } from '@okr/shared-config';

vi.mock('./avatar.service', () => ({ AvatarService: class AvatarService {} }));

import { AvatarImageRefResolver } from './avatar-image-ref.resolver';
import { AvatarService } from './avatar.service';

const CACHE: Record<string, string> = { 'person.k': 'tenant/scs/avatars/k.jpg' };
const STORED: Record<string, string> = { 'person.cold': 'tenant/scs/avatars/cold.jpg' };

describe('AvatarImageRefResolver', () => {
  let resolver: AvatarImageRefResolver;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        { provide: ENV, useValue: { services: { imgixBaseUrl: 'https://img.test' } } },
        { provide: AvatarService, useValue: {
          getCachedStoragePath: (key: string) => CACHE[key] ?? null,
          getRelStorageUrl: (key: string) => (key === 'person.down' ? throwError(() => new Error('offline')) : of(STORED[key] ?? '')),
        } },
      ],
    });
    resolver = TestBed.inject(AvatarImageRefResolver);
  });

  describe('lookup (1.200)', () => {
    it('reads an avatar that is not cached yet from the database', async () => {
      expect(await resolver.lookup('avatar:person.cold')).toBe('tenant/scs/avatars/cold.jpg');
    });
    it('falls back to the default icon for an avatar without a picture or when the read fails', async () => {
      expect(await resolver.lookup('avatar:org.none')).toBe('logo/icons/org.svg');
      expect(await resolver.lookup('avatar:person.down')).toBe('logo/icons/person.svg');
    });
    it('resolves an icon reference and a plain path as resolve does', async () => {
      expect(await resolver.lookup('icon:sailing')).toBe('https://img.test/logo/icons/sailing.svg');
      expect(await resolver.lookup('tenant/scs/a.jpg')).toBe('tenant/scs/a.jpg');
    });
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

  it('re-runs a computed when the avatar cache signal changes', () => {
    const cache = signal(new Map<string, string>());
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: ENV, useValue: { services: { imgixBaseUrl: 'https://img.test' } } },
        { provide: AvatarService, useValue: { getCachedStoragePath: (key: string) => cache().get(key) ?? null } },
      ],
    });
    const reactive = TestBed.inject(AvatarImageRefResolver);
    const shown = computed(() => reactive.resolve('avatar:person.k'));
    expect(shown()).toBe('logo/icons/person.svg');
    cache.set(new Map([['person.k', 'tenant/scs/avatars/k.jpg']]));
    expect(shown()).toBe('tenant/scs/avatars/k.jpg');
  });
});
