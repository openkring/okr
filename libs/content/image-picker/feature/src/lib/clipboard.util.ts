import { PickerPlatform } from '@okr/shared-util-core';

/** The browser or the user refused access to the clipboard. */
export class ClipboardDeniedError extends Error {}

/**
 * Whether images can be read from the clipboard here. The iOS app reads them through the Capacitor plugin;
 * on Android that plugin reads text only, so the app does not offer it. A browser needs the async clipboard API.
 */
export function canReadClipboardImages(platform: PickerPlatform): boolean {
  if (platform === 'ios') return true;
  if (platform === 'android') return false;
  return typeof navigator !== 'undefined' && typeof navigator.clipboard?.read === 'function';
}

/**
 * Read the images on the clipboard. Call it directly inside a tap: Safari refuses the read after an await.
 * @returns the images as files; an empty list when there is no image
 * @throws ClipboardDeniedError when the access is refused
 */
export function readClipboardImages(platform: PickerPlatform): Promise<File[]> {
  return platform === 'ios' ? readNative() : readWeb();
}

async function readWeb(): Promise<File[]> {
  try {
    const items = await navigator.clipboard.read();
    const files: File[] = [];
    for (const item of items) {
      const type = item.types.includes('image/png') ? 'image/png' : item.types.find((t) => t.startsWith('image/'));
      if (type) files.push(toFile(await item.getType(type), type, files.length));
    }
    return files;
  } catch (ex) {
    const name = (ex as { name?: string } | undefined)?.name;
    if (name === 'NotAllowedError') throw new ClipboardDeniedError();
    // Chrome: the clipboard is empty or holds nothing a page can read
    if (name === 'DataError' || name === 'NotFoundError') return [];
    throw ex;
  }
}

async function readNative(): Promise<File[]> {
  const { Clipboard } = await import('@capacitor/clipboard');
  let read;
  try {
    read = await Clipboard.read();
  } catch {
    // the plugin rejects an empty clipboard, and has no other failure
    return [];
  }
  if (!read.type?.startsWith('image/') || !read.value) return [];
  const bytes = Uint8Array.from(atob(read.value.slice(read.value.indexOf(',') + 1)), (c) => c.charCodeAt(0));
  return [toFile(new Blob([bytes], { type: read.type }), read.type, 0)];
}

/** A pasted image has no name: the time keeps a later one from replacing it in storage. */
function toFile(blob: Blob, type: string, index: number): File {
  const now = Date.now();
  const extension = type.split('/')[1].split('+')[0].replace('jpeg', 'jpg');
  return new File([blob], `image-${now}${index ? '-' + index : ''}.${extension}`, { type, lastModified: now });
}
