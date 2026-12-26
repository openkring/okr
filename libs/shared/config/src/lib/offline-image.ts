import { signal } from '@angular/core';

import { ImageRefResolver, resolveImageUrl } from './image-ref-resolver';

/** Images saved on this device: storage path -> device url (`capacitor://…`). Empty unless the user saved pages offline. */
const offlineImages = signal<ReadonlyMap<string, string>>(new Map());

export function setOfflineImages(images: ReadonlyMap<string, string>): void {
  offlineImages.set(images);
}

/** The device url of a saved image, undefined when it is not saved. A signal read: a computed re-runs when images are saved. */
export function offlineImageUrl(path: string): string | undefined {
  return offlineImages().get(path);
}

/**
 * The url to SHOW for an `ImageConfig.url`: the copy saved on this device, else the result of `resolveImageUrl`.
 * For rendering only. A device url must never be stored, mailed, copied or downloaded: use `resolveImageUrl` there.
 */
export function displayImageUrl(resolver: ImageRefResolver | null | undefined, url: string | undefined): string {
  const resolved = resolveImageUrl(resolver, url);
  return offlineImageUrl(resolved) ?? resolved;
}
