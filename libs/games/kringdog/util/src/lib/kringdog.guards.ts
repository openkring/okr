import { Card, Rank, RANKS, Seat, SUITS } from './kringdog.cards';
import { KringDogState } from './kringdog.engine';

const RANKS_ALL: readonly Rank[] = [...RANKS, 'JOKER'];
const PHASES = ['exchange', 'play', 'over'];
/** A plain object (not null, not an array): the first check of every guard on stored or read data. */
export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** One of the four real seats. */
export const isSeat = (v: unknown): v is Seat => v === 0 || v === 1 || v === 2 || v === 3;
const isNum = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v);

function isCard(v: unknown): v is Card {
  return isObj(v) && isNum(v['id']) && (RANKS_ALL as readonly unknown[]).includes(v['rank'])
    && (v['suit'] === null || (SUITS as readonly unknown[]).includes(v['suit']));
}

function isPos(v: unknown): boolean {
  if (!isObj(v)) return false;
  if (v['at'] === 'kennel') return true;
  if (v['at'] === 'ring') return Number.isInteger(v['i']) && (v['i'] as number) >= 0 && (v['i'] as number) < 64;
  return v['at'] === 'home' && (v['i'] === 0 || v['i'] === 1 || v['i'] === 2 || v['i'] === 3);
}

const isMarble = (v: unknown): boolean => isObj(v) && isSeat(v['seat']) && isSeat(v['n']) && isPos(v['pos']) && typeof v['blocking'] === 'boolean';

/** True when `raw` (parsed from storage) has the shape of a `KringDogState`; a stored game that fails is discarded. */
export function isKringDogState(raw: unknown): raw is KringDogState {
  if (!isObj(raw)) return false;
  const s = raw;
  const last = s['lastPlayed'];
  return isNum(s['seed']) && isNum(s['round']) && isSeat(s['dealer']) && isSeat(s['turn'])
    && PHASES.includes(s['phase'] as string)
    && Array.isArray(s['deck']) && s['deck'].every(isCard)
    && Array.isArray(s['hands']) && s['hands'].length === 4 && s['hands'].every(h => Array.isArray(h) && h.every(isCard))
    && Array.isArray(s['marbles']) && s['marbles'].length === 16 && s['marbles'].every(isMarble)
    && Array.isArray(s['given']) && s['given'].length === 4 && s['given'].every(g => g === null || isNum(g))
    && Array.isArray(s['folded']) && s['folded'].length === 4 && s['folded'].every(f => typeof f === 'boolean')
    && (last === null || (isObj(last) && isSeat(last['seat']) && isCard(last['card']) && (RANKS_ALL as readonly unknown[]).includes(last['as'])))
    && (s['winner'] === null || s['winner'] === 0 || s['winner'] === 1);
}
