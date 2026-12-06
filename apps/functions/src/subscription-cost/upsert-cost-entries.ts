import { logger } from 'firebase-functions/v2';
import type { Firestore } from 'firebase-admin/firestore';
import { CostEntryCollection, CostEntryModel, ExchangeRateCollection, ExchangeRateModel, MoneyModel } from '@okr/shared-models';
import { costEntryId, toChf } from '@okr/business-subscription-cost-util';
import { storeDateTimeInZurich } from '../ledger/ledger-balance.util';

const BATCH_SIZE = 400;

export interface UpsertCostEntriesInput {
  contractKey: string;
  tenantId: string;
  source: 'api';
  months: string[];
  rows: { month: string; item: string; amountCents: number; currency: string }[];
  importRef: string;
}

type Op = { kind: 'set'; id: string; data: Record<string, unknown> } | { kind: 'delete'; id: string };

/**
 * Idempotent writer of a contract's `api` cost entries (spec 1.198). Per month: skipped when the contract has a
 * `bill`/`manual` entry; otherwise every row is set under its deterministic id and this contract's other `api`
 * entries of that month are deleted. A month whose rows cannot be converted (no rate at all) is left untouched.
 */
export async function upsertCostEntries(db: Firestore, input: UpsertCostEntriesInput): Promise<{ written: number; deleted: number }> {
  const currencies = [...new Set(input.rows.map(r => r.currency).filter(c => c !== 'CHF'))];
  let rates: ExchangeRateModel[] = [];
  if (currencies.length > 0) {
    const snap = await db.collection(ExchangeRateCollection).where('toCurrency', '==', 'CHF').where('fromCurrency', 'in', currencies).get();
    rates = snap.docs.map(d => d.data() as ExchangeRateModel);
  }

  const stamp = storeDateTimeInZurich(new Date());
  const ops: Op[] = [];
  for (const month of input.months) {
    const existing = await db.collection(CostEntryCollection).where('contractKey', '==', input.contractKey).where('month', '==', month).get();
    if (existing.docs.some(d => !d.data()['isArchived'] && ['bill', 'manual'].includes(d.data()['source']))) continue;

    const monthOps: Op[] = [];
    const keep = new Set<string>();
    try {
      for (const row of input.rows.filter(r => r.month === month)) {
        const { amountChf, fxRate } = toChf(row.amountCents, row.currency, rates, month);
        const id = costEntryId(input.contractKey, month, 'api', row.item);
        keep.add(id);
        const entry = new CostEntryModel(input.tenantId);
        const { okey: _okey, ...fields } = Object.assign(entry, {
          contractKey: input.contractKey, month, item: row.item,
          amount: { ...new MoneyModel(row.amountCents, row.currency) },
          amountChf, fxRate, source: 'api' as const, importRef: input.importRef, updatedAt: stamp,
        });
        monthOps.push({ kind: 'set', id, data: fields });
      }
    } catch (error) {
      logger.warn('upsertCostEntries: no exchange rate, month left untouched', { contractKey: input.contractKey, month, error: String(error) });
      continue;
    }
    for (const d of existing.docs) {
      if (d.data()['source'] === 'api' && !keep.has(d.id)) monthOps.push({ kind: 'delete', id: d.id });
    }
    ops.push(...monthOps);
  }

  for (let i = 0; i < ops.length; i += BATCH_SIZE) {
    const batch = db.batch();
    for (const op of ops.slice(i, i + BATCH_SIZE)) {
      const ref = db.collection(CostEntryCollection).doc(op.id);
      if (op.kind === 'set') batch.set(ref, op.data);
      else batch.delete(ref);
    }
    await batch.commit();
  }
  return { written: ops.filter(o => o.kind === 'set').length, deleted: ops.filter(o => o.kind === 'delete').length };
}
