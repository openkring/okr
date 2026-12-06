import { describe, expect, it } from 'vitest';
import { FRAME_ZOOM_GUARD_STYLE, withFrameZoomGuard } from './frame-zoom-guard.util';

describe('withFrameZoomGuard', () => {
  it('inserts the guard right before </head>', () => {
    const html = '<html><head><title>x</title></head><body>hi</body></html>';
    expect(withFrameZoomGuard(html)).toBe(`<html><head><title>x</title>${FRAME_ZOOM_GUARD_STYLE}</head><body>hi</body></html>`);
  });

  it('matches </head> case-insensitively and only once', () => {
    const html = '<HTML><HEAD></HEAD><body><pre>&lt;/head&gt; </head></pre></body></HTML>';
    expect(withFrameZoomGuard(html)).toBe(`<HTML><HEAD>${FRAME_ZOOM_GUARD_STYLE}</HEAD><body><pre>&lt;/head&gt; </head></pre></body></HTML>`);
  });

  it('prepends the guard to a fragment without a head', () => {
    expect(withFrameZoomGuard('<p>signature</p>')).toBe(`${FRAME_ZOOM_GUARD_STYLE}<p>signature</p>`);
  });

  it('leaves empty content empty, so an empty frame stays blank', () => {
    expect(withFrameZoomGuard('')).toBe('');
  });

  it('uses manipulation, the only value besides none that blocks double-tap zoom in WebKit', () => {
    expect(FRAME_ZOOM_GUARD_STYLE).toContain('touch-action:manipulation');
    expect(FRAME_ZOOM_GUARD_STYLE).not.toContain('pinch-zoom');
  });
});
