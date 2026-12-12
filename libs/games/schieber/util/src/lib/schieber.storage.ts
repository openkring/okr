import { RANKS, SUITS, TRUMP_MODES } from './schieber.cards';
import { SchieberState } from './schieber.engine';

/** localStorage key of the running game; scoped per user with `jassUserKey`. */
export const SCHIEBER_GAME_KEY = 'schieber.game';

const PHASES = ['trump', 'play', 'handDone', 'gameDone'];
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isSeat = (v: unknown) => v === 0 || v === 1 || v === 2 || v === 3;
const isSide = (v: unknown) => v === 'a' || v === 'b';
const isCard = (v: unknown) => isObj(v) && (SUITS as readonly unknown[]).includes(v['suit']) && (RANKS as readonly unknown[]).includes(v['rank']);
const isPlayed = (v: unknown) => isObj(v) && isSeat(v['seat']) && isCard(v['card']);
const isWeis = (v: unknown) => isObj(v) && (v['kind'] === 'sequence' || v['kind'] === 'four')
  && typeof v['points'] === 'number' && typeof v['length'] === 'number' && (RANKS as readonly unknown[]).includes(v['top'])
  && (v['suit'] === undefined || (SUITS as readonly unknown[]).includes(v['suit']));
const isDeclared = (v: unknown) => isObj(v) && isSeat(v['seat']) && Array.isArray(v['weis']) && v['weis'].every(isWeis);
const isSideNums = (v: unknown) => isObj(v) && typeof v['a'] === 'number' && typeof v['b'] === 'number';

/**
 * True when `raw` (parsed from storage) has the shape of a `SchieberState`. A stored game that
 * fails this is discarded on load instead of breaking the page.
 */
export function isSchieberState(raw: unknown): raw is SchieberState {
  if (!isObj(raw)) return false;
  const s = raw;
  return typeof s['id'] === 'string'
    && typeof s['seed'] === 'number'
    && typeof s['handNo'] === 'number'
    && Array.isArray(s['hands']) && s['hands'].length === 4 && s['hands'].every(h => Array.isArray(h) && h.length <= 9 && h.every(isCard))
    && isSeat(s['announcer'])
    && typeof s['pushed'] === 'boolean'
    && (s['trumpMaker'] === null || isSeat(s['trumpMaker']))
    && (s['trump'] === null || (TRUMP_MODES as readonly unknown[]).includes(s['trump']))
    && PHASES.includes(s['phase'] as string)
    && isSeat(s['turn'])
    && Array.isArray(s['trick']) && s['trick'].length < 4 && s['trick'].every(isPlayed)
    && (s['lastTrick'] === null || (Array.isArray(s['lastTrick']) && s['lastTrick'].every(isPlayed)))
    && Array.isArray(s['played']) && s['played'].every(isPlayed)
    && isSideNums(s['cardPoints']) && isSideNums(s['tricksWon'])
    && Array.isArray(s['declared']) && s['declared'].every(isDeclared)
    && (s['weisSide'] === null || isSide(s['weisSide']))
    && (s['stoeckSide'] === null || isSide(s['stoeckSide']))
    && Array.isArray(s['results']) && s['results'].every(r => isObj(r) && isSideNums(r['cardPoints']) && isSideNums(r['weis']) && (TRUMP_MODES as readonly unknown[]).includes(r['trump']))
    && (s['winner'] === null || isSide(s['winner']))
    && typeof s['startedAt'] === 'string';
}
