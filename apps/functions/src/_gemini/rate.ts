import { GeminiControlCollection, GeminiControlKey } from '@okr/shared-models';
import { logger } from 'firebase-functions/v2';
import { FieldPath, getFirestore } from 'firebase-admin/firestore';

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

export const runGeminiRate = makeRunGeminiRate({
  async newestUsdChf() {
    // document ids are `USD-CHF-<date>-snb`: an id range, newest first, needs no composite index
    const snap = await getFirestore()
      .collection('exchange-rates')
      .where(FieldPath.documentId(), '>=', 'USD-CHF-')
      .where(FieldPath.documentId(), '<', 'USD-CHF.')
      .orderBy(FieldPath.documentId(), 'desc')
      .limit(20)
      .get();
    for (const doc of snap.docs) {
      const row = doc.data();
      if (row['source'] === 'snb' && row['fromCurrency'] === 'USD' && row['toCurrency'] === 'CHF') {
        return { rate: Number(row['rate']), date: String(row['date'] ?? '') };
      }
    }
    return undefined;
  },
  async save(rate, date) {
    await getFirestore().collection(GeminiControlCollection).doc(GeminiControlKey).set({ usdChf: rate, usdChfDate: date }, { merge: true });
  },
});
