import { DOCUMENT, DestroyRef, inject } from '@angular/core';

export type GalleryKeyAction = 'next' | 'prev' | 'togglePlayback';

/**
 * What a key does in the full-screen viewer: ← / → and < / > page, Space pauses and resumes a video
 * (or a slideshow: `isVideo` = there is something to pause).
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

/** Pause a playing video, resume a paused one. */
export function toggleVideoPlayback(player: HTMLVideoElement | undefined): void {
  if (!player) return;
  // play() rejects when it is interrupted (e.g. by paging on); there is nothing to handle then
  if (player.paused) player.play().catch(() => undefined);
  else player.pause();
}

/**
 * Keyboard control of a full-screen viewer until it is destroyed; call it in the constructor.
 * Space is cancelled on keydown AND keyup, both in the capture phase: a focused native player toggles
 * itself, and a focused button is pressed, before the event bubbles up here, so that Space would
 * pause and resume at once.
 */
export function listenForGalleryKeys(viewer: {
  isVideo: () => boolean;
  hasMultiple: () => boolean;
  next: () => void;
  prev: () => void;
  togglePlayback: () => void;
  /** false while a dialog on top of the viewer owns the keyboard; default: always enabled */
  enabled?: () => boolean;
}): void {
  const document = inject(DOCUMENT);
  const onKey = (event: KeyboardEvent): void => {
    if (viewer.enabled?.() === false) return;
    const action = getGalleryKeyAction(event, viewer.isVideo(), viewer.hasMultiple());
    if (!action || (event.type === 'keyup' && action !== 'togglePlayback')) return;
    event.preventDefault();
    if (event.type === 'keyup') return;
    if (action === 'next') viewer.next();
    else if (action === 'prev') viewer.prev();
    else if (!event.repeat) viewer.togglePlayback();
  };
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('keyup', onKey, true);
  inject(DestroyRef).onDestroy(() => {
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('keyup', onKey, true);
  });
}
