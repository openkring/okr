import { logger } from 'firebase-functions/v2';
import axios from 'axios';
import * as admin from 'firebase-admin';
import { parseSnbCsv, snbFromMonth } from './snb-csv.util';

// The devkum cube: month-end and monthly average rates of foreign currencies in francs, with a header block before the table.
const SNB_CSV_URL = 'https://data.snb.ch/api/cube/devkum/data/csv/de';

export async function runSnbRates(): Promise<void> {
  logger.info('fetchSnbRates: fetching from SNB');
  const response = await axios.get<string>(SNB_CSV_URL, { responseType: 'text', timeout: 30_000 });
  const rows = parseSnbCsv(String(response.data), snbFromMonth(Date.now()));
  if (rows.length === 0) {
    // an HTML error page or a changed table, not "nothing to do": the rates would silently stay empty
    logger.error('fetchSnbRates: no rates found in the SNB answer');
    return;
  }
  const db = admin.firestore();
  let batch = db.batch();
  let batchCount = 0;
  for (const row of rows) {
    // 1 currency = rate CHF, as ExchangeRateModel and its readers expect
    batch.set(
      db.collection('exchange-rates').doc(`${row.currency}-CHF-${row.date}-snb`),
      {
        tenants: ['scs'],
        isArchived: false,
        fromCurrency: row.currency,
        toCurrency: 'CHF',
        rate: row.rate,
        date: row.date,
        source: 'snb',
        rateType: 'daily',
      },
      { merge: true },
    );
    batchCount++;
    if (batchCount === 400) {
      await batch.commit();
      batch = db.batch();
      batchCount = 0;
    }
  }
  if (batchCount > 0) await batch.commit();
  logger.info(`fetchSnbRates: wrote ${rows.length} rate entries`);
}
