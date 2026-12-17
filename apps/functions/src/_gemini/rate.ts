import { GeminiControlCollection, GeminiControlKey } from '@okr/shared-models';
import { logger } from 'firebase-functions/v2';
import { FieldPath, getFirestore } from 'firebase-admin/firestore';
import { snbFromMonth } from '../exchange-rate/snb-csv.util';

export interface RateDeps {
  newestUsdChf(): Promise<{ rate: number; date: string } | undefined>;
  save(rate: number, date: string): Promise<void>;
}

/** Copies the newest SNB month-end rate USD → CHF to the control document, where askGemini reads it without a query. */
export function makeRunGeminiRate(deps: RateDeps): () => Promise<void> {
  return async () => {
    const newest = await deps.newestUsdChf();
    if (!newest) {
      logger.warn('geminiRate: no USD to CHF rate of the SNB found, the stored rate stays as it is');
      return;
    }
    if (!Number.isFinite(newest.rate) || newest.rate <= 0) {
      logger.error('geminiRate: the newest USD to CHF rate is not usable, the stored rate stays as it is', { date: newest.date });
      return;
    }
    await deps.save(newest.rate, newest.date);
  };
}

const ID_PREFIX = 'USD-CHF-';

/** Ascending range of document ids `USD-CHF-<yyyymmdd>` from the first day of the oldest kept month to the end of the prefix. */
export function rateIdRange(nowMs: number): { from: string; to: string } {
  return { from: `${ID_PREFIX}${snbFromMonth(nowMs).replace('-', '')}01`, to: 'USD-CHF.' };
}

/** The newest usable USD to CHF row of the SNB: right source and direction, a finite rate above 0, a StoreDate. */
export function pickNewestUsdChf(rows: Record<string, unknown>[]): { rate: number; date: string } | undefined {
  let best: { rate: number; date: string } | undefined;
  for (const row of rows) {
    const { rate, date } = row;
    if (row['source'] !== 'snb' || row['fromCurrency'] !== 'USD' || row['toCurrency'] !== 'CHF') continue;
    if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) continue;
    if (typeof date !== 'string' || !/^\d{8}$/.test(date)) continue;
    if (!best || date > best.date) best = { rate, date };
  }
  return best;
}

export const runGeminiRate = makeRunGeminiRate({
  async newestUsdChf() {
    // document ids are `USD-CHF-<date>-snb`. An ascending id range is the default order of a collection, so it needs no
    // index (a descending one would); about 24 rows come back and the newest is picked here.
    const { from, to } = rateIdRange(Date.now());
    const snap = await getFirestore()
      .collection('exchange-rates')
      .where(FieldPath.documentId(), '>=', from)
      .where(FieldPath.documentId(), '<', to)
      .get();
    return pickNewestUsdChf(snap.docs.map((doc) => doc.data()));
  },
  async save(rate, date) {
    await getFirestore().collection(GeminiControlCollection).doc(GeminiControlKey).set({ usdChf: rate, usdChfDate: date }, { merge: true });
  },
});
