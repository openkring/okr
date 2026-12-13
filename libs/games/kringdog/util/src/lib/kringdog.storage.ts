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

/** The stored solo game, or null when missing, unreadable, or not a valid `KringDogState`. Never throws. */
export function readGame(uid: string): KringDogState | null {
  try {
    const raw = storage()?.getItem(KRINGDOG_GAME_KEY(uid));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isKringDogState(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Stores the solo game; `null` removes it. Never throws (private mode, quota, SSR). */
export function writeGame(uid: string, s: KringDogState | null): void {
  try {
    const st = storage();
    if (!st) return;
    if (s === null) st.removeItem(KRINGDOG_GAME_KEY(uid));
    else st.setItem(KRINGDOG_GAME_KEY(uid), JSON.stringify(s));
  } catch {
    /* storage unavailable: the game simply is not saved */
  }
}
