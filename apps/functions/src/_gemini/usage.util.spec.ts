import { GeminiUsageDoc } from '@okr/shared-models';
import { applyAndClaim, applyUsage, warningsToClaim } from './usage.util';

const AT = '20261216120000';
const tokens = { inputTokens: 100, cachedTokens: 10, outputTokens: 50 };

function usage(costUsd: number, warnings: GeminiUsageDoc['warnings'] = []): GeminiUsageDoc {
  return { month: '2026-12', costUsd, cells: {}, indexedDocuments: 0, warnings, refusedDays: [], unpricedModels: [] };
}

describe('applyUsage', () => {
  it('starts from zero', () => {
    const doc = applyUsage(undefined, '2026-12', { kind: 'call', tenantId: 't1', feature: 'receipts', tokens, costUsd: 0.5 });
    expect(doc.month).toBe('2026-12');
    expect(doc.costUsd).toBe(0.5);
    expect(doc.cells['t1']['receipts']).toEqual({ calls: 1, inputTokens: 100, cachedTokens: 10, outputTokens: 50, costUsd: 0.5, withoutAi: 0 });
    expect(doc.warnings).toEqual([]);
  });

  it('adds two calls of one cell', () => {
    const change = { kind: 'call', tenantId: 't1', feature: 'receipts', tokens, costUsd: 0.25 } as const;
    const doc = applyUsage(applyUsage(undefined, '2026-12', change), '2026-12', change);
    expect(doc.cells['t1']['receipts']).toMatchObject({ calls: 2, inputTokens: 200, cachedTokens: 20, outputTokens: 100, costUsd: 0.5 });
  });

  it('costUsd is the total over all cells', () => {
    let doc = applyUsage(undefined, '2026-12', { kind: 'call', tenantId: 't1', feature: 'receipts', tokens, costUsd: 0.25 });
    doc = applyUsage(doc, '2026-12', { kind: 'call', tenantId: 't2', feature: 'contracts', tokens, costUsd: 0.5 });
    expect(doc.costUsd).toBe(0.75);
  });

  it('does not throw on a legacy document without warnings or cells', () => {
    const legacy = { month: '2026-12', costUsd: 1 } as Partial<GeminiUsageDoc>;
    const doc = applyUsage(legacy, '2026-12', { kind: 'indexed' });
    expect(doc.indexedDocuments).toBe(1);
    expect(doc.warnings).toEqual([]);
    expect(doc.cells).toEqual({});
    expect(doc.costUsd).toBe(1);
  });

  it('counts withoutAi and adds a refused day once', () => {
    const c = { kind: 'withoutAi', tenantId: 't1', feature: 'assistant', refusedDay: '20261216' } as const;
    const doc = applyUsage(applyUsage(undefined, '2026-12', c), '2026-12', c);
    expect(doc.cells['t1']['assistant']?.withoutAi).toBe(2);
    expect(doc.refusedDays).toEqual(['20261216']);
    expect(applyUsage(undefined, '2026-12', { ...c, refusedDay: undefined }).refusedDays).toEqual([]);
  });

  it('adds an unpriced model once', () => {
    const c = { kind: 'call', tenantId: 't1', feature: 'receipts', tokens, costUsd: 1, unpricedModel: 'gemini-x' } as const;
    expect(applyUsage(applyUsage(undefined, '2026-12', c), '2026-12', c).unpricedModels).toEqual(['gemini-x']);
  });

  it('does not change its input', () => {
    const before = usage(1);
    applyUsage(before, '2026-12', { kind: 'call', tenantId: 't1', feature: 'receipts', tokens, costUsd: 1 });
    expect(before.costUsd).toBe(1);
    expect(before.cells).toEqual({});
  });
});

describe('warningsToClaim', () => {
  const control = { budgetChf: 20, usdChf: 1 };

  it('claims each threshold once per limit', () => {
    expect(warningsToClaim(usage(15.99), control, AT)).toEqual([]);
    expect(warningsToClaim(usage(16), control, AT)).toEqual([{ percent: 80, limitChf: 20, at: AT }]);
    expect(warningsToClaim(usage(16, [{ percent: 80, limitChf: 20, at: AT }]), control, AT)).toEqual([]);
  });

  it('a jump over both thresholds claims both', () => {
    expect(warningsToClaim(usage(21), control, AT).map((w) => w.percent)).toEqual([80, 100]);
  });

  it('a raised limit warns again', () => {
    const raised = { ...control, raisedLimitChf: 40, raisedMonth: '2026-12' };
    const sent = [
      { percent: 80, limitChf: 20, at: AT },
      { percent: 100, limitChf: 20, at: AT },
    ] as GeminiUsageDoc['warnings'];
    expect(warningsToClaim(usage(32, sent), raised, AT)).toEqual([{ percent: 80, limitChf: 40, at: AT }]);
  });

  it('claims nothing without a limit or without a control document', () => {
    expect(warningsToClaim(usage(100), { budgetChf: 0 }, AT)).toEqual([]);
    expect(warningsToClaim(usage(100), undefined, AT)).toEqual([]);
  });
});

describe('applyAndClaim', () => {
  const change = { kind: 'call', tenantId: 't1', feature: 'receipts', tokens, costUsd: 16 } as const;

  it('applies the change and appends the warnings its total crosses', () => {
    const doc = applyAndClaim(undefined, { budgetChf: 20, usdChf: 1 }, '2026-12', change, AT);
    expect(doc.costUsd).toBe(16);
    expect(doc.warnings).toEqual([{ percent: 80, limitChf: 20, at: AT }]);
  });

  it('keeps earlier warnings and claims nothing twice', () => {
    const first = applyAndClaim(undefined, { budgetChf: 20, usdChf: 1 }, '2026-12', change, AT);
    const second = applyAndClaim(first, { budgetChf: 20, usdChf: 1 }, '2026-12', { ...change, costUsd: 1 }, AT);
    expect(second.warnings).toHaveLength(1);
  });
});
