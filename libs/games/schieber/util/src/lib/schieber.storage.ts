import { hasSharedFields, isCard, isObj } from './schieber.guards';
import { SchieberState } from './schieber.engine';

/** localStorage key of the running game; scoped per user with `jassUserKey`. */
export const SCHIEBER_GAME_KEY = 'schieber.game';

/**
 * True when `raw` (parsed from storage) has the shape of a `SchieberState`. A stored game that
 * fails this is discarded on load instead of breaking the page.
 */
export function isSchieberState(raw: unknown): raw is SchieberState {
  if (!isObj(raw)) return false;
  const s = raw;
  return hasSharedFields(s)
    && typeof s['seed'] === 'number'
    && Array.isArray(s['hands']) && s['hands'].length === 4 && s['hands'].every(h => Array.isArray(h) && h.length <= 9 && h.every(isCard));
}
