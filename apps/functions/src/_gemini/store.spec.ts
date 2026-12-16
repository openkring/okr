import { GeminiUsageDoc } from '@okr/shared-models';

const order: string[] = [];
const written: { ref: string; data: GeminiUsageDoc }[] = [];
const snaps: Record<string, unknown> = {};

vi.mock('firebase-admin/firestore', () => ({
  getFirestore: () => ({
    collection: (col: string) => ({ doc: (id: string) => ({ path: `${col}/${id}` }) }),
    runTransaction: async (fn: (tx: unknown) => Promise<void>) =>
      fn({
        get: async (ref: { path: string }) => {
          order.push(`get ${ref.path}`);
          return { data: () => snaps[ref.path] };
        },
        set: (ref: { path: string }, data: GeminiUsageDoc) => {
          order.push(`set ${ref.path}`);
          written.push({ ref: ref.path, data });
        },
      }),
  }),
}));

import { firestoreGeminiStore } from './store';

describe('firestoreGeminiStore.record', () => {
  beforeEach(() => {
    order.length = 0;
    written.length = 0;
    for (const k of Object.keys(snaps)) delete snaps[k];
  });

  it('reads both documents, then writes one document with cells and the claimed warning', async () => {
    snaps['gemini-control/state'] = { budgetChf: 10, usdChf: 1 };
    await firestoreGeminiStore.record('2026-12', {
      kind: 'call', tenantId: 't1', feature: 'receipts', tokens: { inputTokens: 1, cachedTokens: 0, outputTokens: 2 }, costUsd: 9,
    });
    expect(order.slice(0, 2).sort()).toEqual(['get gemini-control/state', 'get gemini-usage/2026-12']);
    expect(order.slice(2)).toEqual(['set gemini-usage/2026-12']);
    expect(written).toHaveLength(1);
    expect(written[0].data.cells['t1']['receipts']).toMatchObject({ calls: 1, costUsd: 9 });
    expect(written[0].data.warnings).toHaveLength(1);
    expect(written[0].data.warnings[0]).toMatchObject({ percent: 80, limitChf: 10 });
  });

  it('adds to an existing month document', async () => {
    snaps['gemini-usage/2026-12'] = { month: '2026-12', costUsd: 2 };
    await firestoreGeminiStore.record('2026-12', { kind: 'indexed' });
    expect(written[0].data).toMatchObject({ costUsd: 2, indexedDocuments: 1, warnings: [] });
  });
});
