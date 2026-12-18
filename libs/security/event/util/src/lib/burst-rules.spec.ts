import { describe, expect, it } from 'vitest';
import { AttemptSample, BURST_RULE_SCORES, BURST_THRESHOLDS, evaluateBursts, isRejectedSpike } from './burst-rules';

const T0 = Date.parse('2026-12-14T12:00:00.000Z');
const at = (minutes: number, seconds = 0) => new Date(T0 + minutes * 60_000 + seconds * 1000).toISOString();

function fail(over: Partial<AttemptSample> = {}): AttemptSample {
  return { at: at(0), kind: 'loginFailed', source: 'log', account: 'u1', known: true, ip: '', ...over };
}

/** n samples spread evenly over `spanMinutes`, first at minute 0. */
function spread(n: number, spanMinutes: number, make: (i: number) => Partial<AttemptSample>): AttemptSample[] {
  return Array.from({ length: n }, (_, i) => fail({ at: at(n === 1 ? 0 : (i * spanMinutes) / (n - 1)), ...make(i) }));
}

describe('evaluateBursts', () => {
  it('exposes the thresholds', () => {
    expect(BURST_THRESHOLDS).toEqual({ failByAccount: 10, failByIp: 30, enumNames: 20, resetByAccount: 5 });
  });

  it('exposes the scores', () => {
    expect(BURST_RULE_SCORES).toEqual({ failBurst: 60, enum: 60, reset: 40, rejected: 30 });
  });

  it('10 failures of one account in 15 minutes raise failBurst, 9 do not', () => {
    const ten = spread(10, 10, () => ({}));
    expect(evaluateBursts(ten)).toEqual([
      { rule: 'failBurst', type: 'loginFailedBurst', by: 'account', subject: 'u1', count: 10, lastAt: at(10), score: 60 },
    ]);
    expect(evaluateBursts(ten.slice(1))).toEqual([]);
  });

  it('10 failures spread over 16 minutes raise nothing', () => {
    expect(evaluateBursts(spread(10, 16, () => ({})))).toEqual([]);
  });

  it('attempts exactly 15 minutes apart still belong together', () => {
    const s = [...spread(9, 5, () => ({})), fail({ at: at(15) })];
    expect(evaluateBursts(s)).toHaveLength(1);
    expect(evaluateBursts([...spread(9, 5, () => ({})), fail({ at: at(15, 1) })])).toEqual([]);
  });

  it('30 from one ip raise failBurst by ip, 29 do not', () => {
    const thirty = spread(30, 10, (i) => ({ account: `a${i}`, ip: '1.2.3.4', source: i % 2 ? 'proxied' : 'callable' }));
    expect(evaluateBursts(thirty)).toEqual([
      { rule: 'failBurst', type: 'loginFailedBurst', by: 'ip', subject: '1.2.3.4', count: 30, lastAt: at(10), score: 60 },
    ]);
    expect(evaluateBursts(thirty.slice(1))).toEqual([]);
  });

  it('25 failures of 25 accounts from one ip raise nothing', () => {
    expect(evaluateBursts(spread(25, 10, (i) => ({ account: `a${i}`, ip: '1.2.3.4' })))).toEqual([]);
  });

  it('counts a window that crosses the hour', () => {
    const s = Array.from({ length: 10 }, (_, i) => fail({ at: at(55 + i) }));
    expect(evaluateBursts(s)).toHaveLength(1);
  });

  it('takes the larger of proxied log entries and callable failures', () => {
    const five = (source: AttemptSample['source']) => spread(5, 5, () => ({ source }));
    expect(evaluateBursts([...five('proxied'), ...five('callable')])).toEqual([]);
    const both = evaluateBursts([...five('proxied'), ...five('callable'), ...spread(5, 5, () => ({ source: 'log' }))]);
    expect(both).toHaveLength(1);
    expect(both[0].count).toBe(10);
  });

  it('count is the largest window and lastAt its last attempt', () => {
    const first = spread(10, 5, () => ({}));
    const second = Array.from({ length: 12 }, (_, i) => fail({ at: at(60 + i) }));
    const [f] = evaluateBursts([...second, ...first]);
    expect(f.count).toBe(12);
    expect(f.lastAt).toBe(at(71));
  });

  it('on a tie the later window wins', () => {
    const a = Array.from({ length: 10 }, (_, i) => fail({ at: at(i) }));
    const b = Array.from({ length: 10 }, (_, i) => fail({ at: at(60 + i) }));
    expect(evaluateBursts([...a, ...b])[0].lastAt).toBe(at(69));
  });

  it('picks the window by the log + max formula, not by raw sample count', () => {
    const rawHigher = [
      ...spread(15, 5, () => ({ source: 'proxied' })),
      ...spread(15, 5, () => ({ source: 'callable' })),
    ];
    const totalHigher = Array.from({ length: 16 }, (_, i) => fail({ at: at(60 + i), source: 'log' }));
    const [f] = evaluateBursts([...rawHigher, ...totalHigher]);
    expect(f.count).toBe(16);
    expect(f.lastAt).toBe(at(75));
  });

  it('ignores samples with a malformed time', () => {
    const bad = (i: number) => fail({ at: i % 2 ? 'not a date' : '' });
    expect(evaluateBursts([...spread(9, 5, () => ({})), ...[0, 1, 2, 3].map(bad)])).toEqual([]);
    const out = evaluateBursts([bad(0), ...spread(10, 5, () => ({})), bad(1), bad(2)]);
    expect(out).toHaveLength(1);
    expect(out[0].count).toBe(10);
    expect(out[0].lastAt).toBe(at(5));
  });

  it('20 distinct unknown names from one ip in an hour raise enum, the same name 20 times does not', () => {
    const names = spread(20, 50, (i) => ({ account: `name${i}`, known: false, ip: '9.9.9.9' }));
    expect(evaluateBursts(names)).toEqual([
      { rule: 'enum', type: 'enumeration', by: 'ip', subject: '9.9.9.9', count: 20, lastAt: at(50), score: 60 },
    ]);
    expect(evaluateBursts(names.slice(1))).toEqual([]);
    expect(evaluateBursts(spread(20, 50, () => ({ account: 'same', known: false, ip: '9.9.9.9' })))).toEqual([]);
  });

  it('known accounts never count for enum', () => {
    expect(evaluateBursts(spread(20, 50, (i) => ({ account: `u${i}`, known: true, ip: '9.9.9.9' })))).toEqual([]);
  });

  it('5 resets of one account in an hour raise reset, 4 do not', () => {
    const five = spread(5, 60, () => ({ kind: 'resetRequested' }));
    expect(evaluateBursts(five)).toEqual([
      { rule: 'reset', type: 'resetBurst', by: 'account', subject: 'u1', count: 5, lastAt: at(60), score: 40 },
    ]);
    expect(evaluateBursts(five.slice(1))).toEqual([]);
  });

  it('reset samples never count for login rules and login samples never for reset', () => {
    expect(evaluateBursts(spread(10, 5, () => ({ kind: 'resetRequested' }))).map((f) => f.rule)).toEqual(['reset']);
    expect(evaluateBursts(spread(5, 5, () => ({ account: 'x', known: false, ip: '1.1.1.1' })))).toEqual([]);
    expect(evaluateBursts(spread(30, 5, (i) => ({ kind: 'resetRequested', account: `r${i}`, known: false, ip: '1.1.1.1' })))).toEqual([]);
  });

  it('skips an empty account or ip for that grouping', () => {
    expect(evaluateBursts(spread(10, 5, () => ({ account: '' })))).toEqual([]);
    expect(evaluateBursts(spread(30, 5, (i) => ({ account: `a${i}`, ip: '' })))).toEqual([]);
    expect(evaluateBursts(spread(20, 5, (i) => ({ account: `n${i}`, known: false, ip: '' })))).toEqual([]);
    expect(evaluateBursts(spread(20, 5, () => ({ account: '', known: false, ip: '2.2.2.2' })))).toEqual([]);
  });

  it('gives one finding per rule, by and subject, in a deterministic order, and leaves the input alone', () => {
    const s = [
      ...spread(16, 5, () => ({ account: 'b', ip: '1.1.1.1' })),
      ...spread(16, 5, () => ({ account: 'a', ip: '1.1.1.1' })),
      ...spread(5, 5, () => ({ kind: 'resetRequested', account: 'a' })),
    ].reverse();
    const copy = JSON.parse(JSON.stringify(s));
    const out = evaluateBursts(s);
    expect(s).toEqual(copy);
    expect(out.map((f) => `${f.rule}/${f.by}/${f.subject}`)).toEqual(['failBurst/account/a', 'failBurst/account/b', 'failBurst/ip/1.1.1.1', 'reset/account/a']);
    expect(evaluateBursts([...s].reverse())).toEqual(out);
  });

  it('handles 20000 samples in one group', () => {
    const n = 20_000;
    const s = Array.from({ length: n }, (_, i) => fail({ at: new Date(T0 + i * 40).toISOString(), account: `n${i % 500}`, known: false, ip: '3.3.3.3' }));
    const out = evaluateBursts(s);
    const ip = out.find((f) => f.rule === 'failBurst' && f.by === 'ip');
    expect(ip?.count).toBe(n);
    expect(out.find((f) => f.rule === 'enum')?.count).toBe(500);
    expect(out.filter((f) => f.by === 'account')).toHaveLength(500);
  });
});

describe('isRejectedSpike', () => {
  it('132 against a mean of 3 and floor 100 is true, 99 is false, 480 against a mean of 100 is false', () => {
    expect(isRejectedSpike(132, 3, 100)).toBe(true);
    expect(isRejectedSpike(99, 3, 100)).toBe(false);
    expect(isRejectedSpike(480, 100, 100)).toBe(false);
  });
});
