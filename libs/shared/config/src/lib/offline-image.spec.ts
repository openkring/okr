import { computed } from '@angular/core';
import { afterEach, describe, expect, it } from 'vitest';

import { ImageRefResolver, lookupImageUrl, resolveImageUrl } from './image-ref-resolver';
import { displayImageUrl, setOfflineImages } from './offline-image';

const resolver: ImageRefResolver = { resolve: url => (url === 'avatar:a' ? 'tenant/x/a.jpg' : url) };
const LOCAL = 'capacitor://localhost/_capacitor_file_/a.webp';

describe('displayImageUrl', () => {
  afterEach(() => setOfflineImages(new Map()));

  it('behaves like resolveImageUrl while nothing is saved', () => {
    expect(displayImageUrl(null, 'tenant/x/a.jpg')).toBe('tenant/x/a.jpg');
    expect(displayImageUrl(resolver, 'avatar:a')).toBe('tenant/x/a.jpg');
    expect(displayImageUrl(null, undefined)).toBe('');
  });

  it('shows the saved copy, also of a resolved reference, and updates a computed', () => {
    const shown = computed(() => displayImageUrl(resolver, 'avatar:a'));
    expect(shown()).toBe('tenant/x/a.jpg');
    setOfflineImages(new Map([['tenant/x/a.jpg', LOCAL]]));
    expect(shown()).toBe(LOCAL);
    expect(displayImageUrl(null, 'tenant/x/b.jpg')).toBe('tenant/x/b.jpg');
  });

  it('never leaks a device url into resolveImageUrl or lookupImageUrl (stored, mailed)', async () => {
    setOfflineImages(new Map([['tenant/x/a.jpg', LOCAL]]));
    expect(resolveImageUrl(resolver, 'tenant/x/a.jpg')).toBe('tenant/x/a.jpg');
    expect(await lookupImageUrl(resolver, 'avatar:a')).toBe('tenant/x/a.jpg');
  });
});
