import { RANKS, SUITS, TRUMP_MODES } from './schieber.cards';
import { isSchieberRules } from './schieber.settings';

/* Shape checks shared by the stored game and the public table state. Internal: not exported from the lib. */

export const PHASES = ['trump', 'play', 'handDone', 'gameDone'];
export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export const isSeat = (v: unknown) => v === 0 || v === 1 || v === 2 || v === 3;
export const isSide = (v: unknown) => v === 'a' || v === 'b';
export const isCard = (v: unknown) => isObj(v) && (SUITS as readonly unknown[]).includes(v['suit']) && (RANKS as readonly unknown[]).includes(v['rank']);
export const isPlayed = (v: unknown) => isObj(v) && isSeat(v['seat']) && isCard(v['card']);
export const isWeis = (v: unknown) => isObj(v) && (v['kind'] === 'sequence' || v['kind'] === 'four')
  && typeof v['points'] === 'number' && typeof v['length'] === 'number' && (RANKS as readonly unknown[]).includes(v['top'])
  && (v['suit'] === undefined || (SUITS as readonly unknown[]).includes(v['suit']));
export const isDeclared = (v: unknown) => isObj(v) && isSeat(v['seat']) && Array.isArray(v['weis']) && v['weis'].every(isWeis);
export const isSideNums = (v: unknown) => isObj(v) && typeof v['a'] === 'number' && typeof v['b'] === 'number';


/** Every field of `SchieberState` except `hands` and `seed`, which the public table state leaves out. */
export function hasSharedFields(s: Record<string, unknown>): boolean {
  return typeof s['id'] === 'string'
    && typeof s['handNo'] === 'number'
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
    && typeof s['startedAt'] === 'string'
    && (s['rules'] === undefined || isSchieberRules(s['rules']));
}
