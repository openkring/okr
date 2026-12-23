import { describe, expect, it } from 'vitest';

import { getGalleryKeyAction } from './gallery-key.util';

const key = (name: string, modifiers = {}) => ({ key: name, ctrlKey: false, metaKey: false, altKey: false, ...modifiers });

describe('getGalleryKeyAction', () => {
  it.each([true, false])('pages with the arrows and with < / > (video: %s)', (isVideo) => {
    expect(getGalleryKeyAction(key('ArrowRight'), isVideo, true)).toBe('next');
    expect(getGalleryKeyAction(key('>'), isVideo, true)).toBe('next');
    expect(getGalleryKeyAction(key('ArrowLeft'), isVideo, true)).toBe('prev');
    expect(getGalleryKeyAction(key('<'), isVideo, true)).toBe('prev');
  });

  it('does not page a single item', () => {
    expect(getGalleryKeyAction(key('ArrowRight'), true, false)).toBeUndefined();
    expect(getGalleryKeyAction(key('<'), false, false)).toBeUndefined();
  });

  it('toggles playback with Space on a video only, single or not', () => {
    expect(getGalleryKeyAction(key(' '), true, true)).toBe('togglePlayback');
    expect(getGalleryKeyAction(key(' '), true, false)).toBe('togglePlayback');
    expect(getGalleryKeyAction(key(' '), false, true)).toBeUndefined();
  });

  it('leaves key combinations and other keys to the browser', () => {
    expect(getGalleryKeyAction(key('ArrowLeft', { altKey: true }), true, true)).toBeUndefined();
    expect(getGalleryKeyAction(key('ArrowLeft', { metaKey: true }), true, true)).toBeUndefined();
    expect(getGalleryKeyAction(key('Escape'), true, true)).toBeUndefined();
  });
});
