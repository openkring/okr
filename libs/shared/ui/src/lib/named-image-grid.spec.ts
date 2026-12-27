import '@angular/compiler';
import { describe, expect, it } from 'vitest';

import { tileImageUrl } from './named-image-grid';

const BASE = 'https://example.imgix.net';

describe('tileImageUrl', () => {
  it('gives a stored image the size of a tile', () => {
    expect(tileImageUrl('tenant/t/section/s/a.jpg', BASE)).toMatch(/^https:\/\/example\.imgix\.net\/tenant\/t\/section\/s\/a\.jpg\?.*w=600/);
  });

  it('replaces the size in a full imgix address', () => {
    const url = tileImageUrl(`${BASE}/tenant/t/section/s/a.jpg?auto=format&fit=max&w=1600`, BASE);
    expect(url).toContain('w=600');
    expect(url).not.toContain('w=1600');
    expect(url.split('?')).toHaveLength(2);
  });

  it('leaves addresses of other hosts and inline images as they are', () => {
    for (const url of ['https://other.example/a.jpg?w=1600', 'data:image/png;base64,AA==']) expect(tileImageUrl(url, BASE)).toBe(url);
  });
});
