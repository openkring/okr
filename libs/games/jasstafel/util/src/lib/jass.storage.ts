import { normalizeConfig } from './jass.config';
import { CARD_POINTS, JASS_CHALK_UNITS, JASS_VARIANTS, JassChalk, JassGame } from './jass.types';

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

/**
 * Trusts a game read back from `localStorage` only if every field the engine and the templates
 * dereference is there. A half-written or hand-edited entry would otherwise throw on every render
 * and lock the page until site data is cleared; returning null starts the page fresh instead.
 */
export function parseStoredGame(raw: unknown): JassGame | null {
  if (!isObject(raw)) return null;
  const g = raw as unknown as JassGame;
  if (typeof g.id !== 'string' || !JASS_VARIANTS.includes(g.variant)) return null;
  if (!Array.isArray(g.players) || !g.players.every(p => isObject(p) && isObject(p.avatar))) return null;
  const n = g.players.length;
  if (!Array.isArray(g.sides) || g.sides.length === 0) return null;
  if (!g.sides.every(s => isObject(s) && typeof s.id === 'string' && Array.isArray(s.playerIdx)
    && s.playerIdx.every(i => isInt(i) && i >= 0 && i < n))) return null;
  if (!Array.isArray(g.hands)) return null;
  if (!g.hands.every(h => isObject(h) && isInt(h.trumpMakerIdx) && typeof h.trump === 'string'
    && isObject(h.cardPoints) && isObject(h.weis))) return null;
  const sideIds = g.sides.map(s => s.id);
  const chalks = (Array.isArray(g.chalks) ? g.chalks : []).filter((c): c is JassChalk => isObject(c)
    && sideIds.includes(c.sideId) && JASS_CHALK_UNITS.includes(c.unit)
    && isInt(c.afterHand) && c.afterHand >= 0 && c.afterHand <= g.hands.length);
  return { ...g, chalks, config: normalizeConfig(g.config) };
}

/** Differenzler announcements entered before a hand; kept only if they fit the running game. */
export function parsePending(raw: unknown, game: JassGame | null): number[] | null {
  if (!game || game.variant !== 'differenzler' || !Array.isArray(raw)) return null;
  if (raw.length !== game.sides.length) return null;
  return raw.every(v => isInt(v) && v >= 0 && v <= CARD_POINTS) ? (raw as number[]) : null;
}

/** Storage that throws (private mode, blocked site data) flips `ok`; the caller shows a note. */
export type JassStorageFlag = { ok: boolean };

export const JASS_ARCHIVE_KEY = 'jasstafel.archive';
export const JASS_ARCHIVE_MAX = 20;

/** `jasstafel.game` → `jasstafel.game.<uid>`: every signed-in user has their own slate on a shared device. */
export const jassUserKey = (key: string, uid: string): string => `${key}.${uid}`;

/** Storage that throws flips `ok`; a value that does not parse is only treated as missing. */
export function readStored<T>(key: string, flag: JassStorageFlag): T | null {
  let text: string | null;
  try {
    text = localStorage.getItem(key);
  } catch {
    flag.ok = false;
    return null;
  }
  try {
    return JSON.parse(text ?? 'null') as T | null;
  } catch {
    return null;
  }
}

export function writeStored(key: string, value: unknown, flag: JassStorageFlag): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    flag.ok = false;
  }
}

/** The archive of `uid` as stored; entries that do not parse are dropped. */
export function readJassArchive(uid: string, flag: JassStorageFlag): JassGame[] {
  const raw = readStored<unknown>(jassUserKey(JASS_ARCHIVE_KEY, uid), flag);
  return (Array.isArray(raw) ? raw : []).map(parseStoredGame).filter((g): g is JassGame => !!g);
}

/**
 * Adds a finished game from outside the Jasstafel (e.g. the Schieber card game) to the history of
 * `uid`: newest first, an entry with the same id replaced, capped at `JASS_ARCHIVE_MAX`.
 * Returns false when storage refused the write.
 */
export function prependToJassArchive(uid: string, game: JassGame): boolean {
  const flag: JassStorageFlag = { ok: true };
  const others = readJassArchive(uid, flag).filter(g => g.id !== game.id);
  writeStored(jassUserKey(JASS_ARCHIVE_KEY, uid), [game, ...others].slice(0, JASS_ARCHIVE_MAX), flag);
  return flag.ok;
}
