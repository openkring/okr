import { isKringDogState } from './kringdog.guards';
import { KringDogState } from './kringdog.engine';

/** localStorage key of the solo game, per user. */
export const KRINGDOG_GAME_KEY = (uid: string): string => `kringdog.game.${uid}`;
export const KRINGDOG_SETTINGS_KEY = 'kringdog.settings';

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/** The JSON stored under `key`, or undefined when missing or unreadable. Never throws (private mode, SSR). */
export function readStored(key: string): unknown {
  try {
    const raw = storage()?.getItem(key);
    return raw ? (JSON.parse(raw) as unknown) : undefined;
  } catch {
    return undefined;
  }
}

/** Stores `value` as JSON under `key`; null removes it. Never throws (private mode, quota, SSR). */
export function writeStored(key: string, value: unknown): void {
  try {
    const st = storage();
    if (!st) return;
    if (value === null) st.removeItem(key);
    else st.setItem(key, JSON.stringify(value));
  } catch {
    /* storage unavailable: the value simply is not kept */
  }
}

/** The stored solo game, or null when missing, unreadable, or not a valid `KringDogState`. Never throws. */
export function readGame(uid: string): KringDogState | null {
  const parsed = readStored(KRINGDOG_GAME_KEY(uid));
  return isKringDogState(parsed) ? parsed : null;
}

/** Stores the solo game; `null` removes it. Never throws. */
export function writeGame(uid: string, s: KringDogState | null): void {
  writeStored(KRINGDOG_GAME_KEY(uid), s);
}
