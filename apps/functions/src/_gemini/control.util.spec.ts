import { GeminiControlDoc, GeminiUsageDoc } from '@okr/shared-models';
import { geminiStatus } from '@okr/shared-util-core';
import { describe, expect, it } from 'vitest';
import { ControlError, RequestError, nextControl, parseControlRequest, planControl } from './control.util';

const MONTH = '2026-12';
const AT = '20261217101500';
const control = (over: Partial<GeminiControlDoc> = {}): GeminiControlDoc => ({
  budgetChf: 20, raisedLimitChf: 0, raisedMonth: '', manualBlock: false, blockedAt: '', usdChf: 0.8, usdChfDate: '20261130', ...over,
});
const usage = (costUsd: number, over: Partial<GeminiUsageDoc> = {}): GeminiUsageDoc => ({
  month: MONTH, costUsd, cells: {}, indexedDocuments: 0, warnings: [], refusedDays: [], unpricedModels: [], ...over,
});
// 0.8 CHF per USD: USD 10 = CHF 8, USD 25 = CHF 20 (the limit), USD 30 = CHF 24
const BELOW = 10;
const AT_LIMIT = 25;

describe('nextControl budget', () => {
  it.each([0, -5, NaN, Infinity, 10_000.01])('rejects a budget of %s', (budgetChf) => {
    expect(() => nextControl(control(), usage(0), { action: 'budget', budgetChf }, MONTH, AT)).toThrow(ControlError);
    try {
      nextControl(control(), usage(0), { action: 'budget', budgetChf }, MONTH, AT);
    } catch (err) {
      expect((err as ControlError).reason).toBe('amount');
    }
  });

  it('sets the budget and keeps everything else; a missing document starts from defaults', () => {
    expect(nextControl(control({ manualBlock: true, blockedAt: AT }), usage(0), { action: 'budget', budgetChf: 30 }, MONTH, AT)).toEqual(
      control({ budgetChf: 30, manualBlock: true, blockedAt: AT }),
    );
    expect(nextControl(undefined, undefined, { action: 'budget', budgetChf: 10_000 }, MONTH, AT).budgetChf).toBe(10_000);
  });

  it('applies at once: a raised limit of this month gives way to the new budget', () => {
    const next = nextControl(control({ raisedLimitChf: 40, raisedMonth: MONTH }), usage(AT_LIMIT), { action: 'budget', budgetChf: 50 }, MONTH, AT);
    expect(geminiStatus(next, usage(AT_LIMIT), MONTH)).toBe('active');
    expect(next.raisedLimitChf).toBe(0);
  });
});

describe('nextControl block', () => {
  it('sets the manual block and the time', () => {
    const next = nextControl(control(), usage(0), { action: 'block' }, MONTH, AT);
    expect(next).toMatchObject({ manualBlock: true, blockedAt: AT, budgetChf: 20 });
    expect(geminiStatus(next, usage(0), MONTH)).toBe('manual');
  });

  it('is idempotent and keeps the first time', () => {
    const once = nextControl(control(), usage(0), { action: 'block' }, MONTH, AT);
    expect(nextControl(once, usage(0), { action: 'block' }, MONTH, '20261218000000')).toEqual(once);
  });
});

describe('nextControl unblock', () => {
  it('below the limit only clears the manual block', () => {
    const blocked = control({ manualBlock: true, blockedAt: AT });
    const next = nextControl(blocked, usage(BELOW), { action: 'unblock' }, MONTH, AT);
    expect(next).toEqual(control());
    expect(geminiStatus(next, usage(BELOW), MONTH)).toBe('active');
  });

  it('ignores a given limit when the cost is below the limit', () => {
    const next = nextControl(control({ manualBlock: true }), usage(BELOW), { action: 'unblock', limitChf: 40 }, MONTH, AT);
    expect(next.raisedLimitChf).toBe(0);
  });

  it('at the limit without a new limit asks for one', () => {
    try {
      nextControl(control(), usage(AT_LIMIT), { action: 'unblock' }, MONTH, AT);
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(ControlError);
      expect((err as ControlError).reason).toBe('limit-needed');
    }
  });

  it('a limit at or below the current cost is an amount error', () => {
    for (const limitChf of [20, 24, 5, 10_001, NaN]) {
      try {
        nextControl(control(), usage(30), { action: 'unblock', limitChf }, MONTH, AT);
        expect.unreachable();
      } catch (err) {
        expect((err as ControlError).reason).toBe('amount');
      }
    }
  });

  it('raises the limit for this month only and leaves the budget', () => {
    const next = nextControl(control(), usage(AT_LIMIT), { action: 'unblock', limitChf: 40 }, MONTH, AT);
    expect(next).toMatchObject({ raisedLimitChf: 40, raisedMonth: MONTH, budgetChf: 20, manualBlock: false });
    expect(geminiStatus(next, usage(AT_LIMIT), MONTH)).toBe('active');
    // next month the budget applies again
    expect(geminiStatus(next, usage(AT_LIMIT), '2027-01')).toBe('budget');
  });

  it('really unblocks the manual block and the reached limit, and both at once', () => {
    const cases: [string, GeminiControlDoc, GeminiUsageDoc, number | undefined][] = [
      ['manual', control({ manualBlock: true, blockedAt: AT }), usage(BELOW), undefined],
      ['limit', control(), usage(AT_LIMIT), 40],
      ['both', control({ manualBlock: true, blockedAt: AT }), usage(30), 40],
    ];
    for (const [name, c, u, limitChf] of cases) {
      expect(geminiStatus(c, u, MONTH), name).not.toBe('active');
      const next = nextControl(c, u, { action: 'unblock', ...(limitChf ? { limitChf } : {}) }, MONTH, AT);
      expect(geminiStatus(next, u, MONTH), name).toBe('active');
      expect(next.blockedAt, name).toBe('');
    }
  });

  it('both at once without a limit still asks for one', () => {
    expect(() => nextControl(control({ manualBlock: true }), usage(30), { action: 'unblock' }, MONTH, AT)).toThrow(ControlError);
  });

  it('is idempotent when nothing is blocked', () => {
    expect(nextControl(control(), usage(BELOW), { action: 'unblock' }, MONTH, AT)).toEqual(control());
  });

  it('without a limit set nothing is blocked by cost', () => {
    expect(nextControl(control({ budgetChf: 0 }), usage(1000), { action: 'unblock' }, MONTH, AT).budgetChf).toBe(0);
  });
});

describe('planControl', () => {
  it('reports no change and no activity for a repeated block or unblock', () => {
    const blocked = control({ manualBlock: true, blockedAt: AT });
    expect(planControl(blocked, usage(BELOW), { action: 'block' }, MONTH, AT).activity).toBeUndefined();
    expect(planControl(control(), usage(BELOW), { action: 'unblock' }, MONTH, AT).activity).toBeUndefined();
    expect(planControl(control(), usage(BELOW), { action: 'budget', budgetChf: 20 }, MONTH, AT).activity).toBeUndefined();
  });

  it('names the activity of a change', () => {
    expect(planControl(control(), usage(BELOW), { action: 'block' }, MONTH, AT).activity).toEqual({ action: 'gemini-block', payload: {} });
    expect(planControl(control(), usage(BELOW), { action: 'budget', budgetChf: 30 }, MONTH, AT).activity).toEqual({
      action: 'gemini-budget', payload: { budgetChf: 30 },
    });
    expect(planControl(control(), usage(AT_LIMIT), { action: 'unblock', limitChf: 40 }, MONTH, AT).activity).toEqual({
      action: 'gemini-unblock', payload: { limitChf: 40 },
    });
  });

  it('logs a limit only when it was applied', () => {
    const ignored = planControl(control({ manualBlock: true, blockedAt: AT, raisedLimitChf: 40, raisedMonth: MONTH }), usage(BELOW), { action: 'unblock', limitChf: 40 }, MONTH, AT);
    expect(ignored.activity).toEqual({ action: 'gemini-unblock', payload: {} });
  });

  it('logs a limit that repeats last month\'s amount, since this month it is applied again', () => {
    const plan = planControl(control({ raisedLimitChf: 40, raisedMonth: '2026-11' }), usage(AT_LIMIT), { action: 'unblock', limitChf: 40 }, MONTH, AT);
    expect(plan.control).toMatchObject({ raisedLimitChf: 40, raisedMonth: MONTH });
    expect(plan.activity).toEqual({ action: 'gemini-unblock', payload: { limitChf: 40 } });
  });

  it('claims the warnings a lowered budget crosses, once', () => {
    const lowered = planControl(control(), usage(BELOW), { action: 'budget', budgetChf: 8 }, MONTH, AT);
    expect(lowered.claimed).toEqual([{ percent: 80, limitChf: 8, at: AT }, { percent: 100, limitChf: 8, at: AT }]);
    const again = planControl(lowered.control, usage(BELOW, { warnings: lowered.claimed }), { action: 'budget', budgetChf: 8 }, MONTH, AT);
    expect(again.claimed).toEqual([]);
  });

  it('claims nothing without a usage document', () => {
    expect(planControl(control(), undefined, { action: 'budget', budgetChf: 1 }, MONTH, AT).claimed).toEqual([]);
  });
});

describe('parseControlRequest', () => {
  it('accepts the three actions', () => {
    expect(parseControlRequest({ action: 'budget', budgetChf: 20 })).toEqual({ action: 'budget', budgetChf: 20 });
    expect(parseControlRequest({ action: 'block' })).toEqual({ action: 'block' });
    expect(parseControlRequest({ action: 'unblock' })).toEqual({ action: 'unblock' });
    expect(parseControlRequest({ action: 'unblock', limitChf: 40 })).toEqual({ action: 'unblock', limitChf: 40 });
  });

  it.each([
    undefined, null, 'block', 5, [], {}, { action: 'delete' }, { action: 1 },
    { action: 'budget' }, { action: 'budget', budgetChf: '20' }, { action: 'budget', budgetChf: 0 }, { action: 'budget', budgetChf: -1 },
    { action: 'budget', budgetChf: NaN }, { action: 'budget', budgetChf: Infinity }, { action: 'budget', budgetChf: 10_001 },
    { action: 'block', budgetChf: 20 },
    { action: 'unblock', limitChf: '40' }, { action: 'unblock', limitChf: null }, { action: 'unblock', limitChf: 0 },
    { action: 'unblock', limitChf: 10_001 }, { action: 'unblock', limitChf: NaN },
  ])('rejects %j', (data) => {
    expect(() => parseControlRequest(data)).toThrow(RequestError);
  });
});
