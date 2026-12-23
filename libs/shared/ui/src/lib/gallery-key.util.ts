export type GalleryKeyAction = 'next' | 'prev' | 'togglePlayback';

/**
 * What a key does in the full-screen viewer: ← / → and < / > page, Space pauses and resumes a video.
 * `<` and `>` are matched as characters, so they work on every keyboard layout. A key combined with
 * Ctrl, Cmd or Alt belongs to the browser.
 */
export function getGalleryKeyAction(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey'>,
    isVideo: boolean, hasMultiple: boolean): GalleryKeyAction | undefined {
  if (event.ctrlKey || event.metaKey || event.altKey) return undefined;
  if (event.key === ' ') return isVideo ? 'togglePlayback' : undefined;
  if (!hasMultiple) return undefined;
  if (event.key === 'ArrowRight' || event.key === '>') return 'next';
  if (event.key === 'ArrowLeft' || event.key === '<') return 'prev';
  return undefined;
}
