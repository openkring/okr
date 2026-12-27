import { isGuestBrowserId } from '@okr/travel-journal-util';

const DEVICE_KEY = 'okr-journal-guest-device';

/** The random ID of this browser; without storage a new one per call, so the caller keeps it. */
export function guestBrowserId(storage: Storage | undefined): string {
  const stored = readItem(storage, DEVICE_KEY);
  if (isGuestBrowserId(stored)) return stored;
  const id = crypto.randomUUID();
  writeItem(storage, DEVICE_KEY, id);
  return id;
}

function readItem(storage: Storage | undefined, key: string): string | null {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function writeItem(storage: Storage | undefined, key: string, value: string): void {
  try {
    storage?.setItem(key, value);
  } catch {
    // private mode or a full storage: the value lasts while the page is open
  }
}
