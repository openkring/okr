import { DEFAULT_KEY, DEFAULT_TENANTS } from '@okr/shared-constants';
import { OkrModel } from './base.model';
import { MoneyModel } from './money.model';

export type CostEntrySource = 'api' | 'bill' | 'plan' | 'manual';

/**
 * One cost of one subscription contract in one month of use (spec 1.198 §5.2).
 * Deterministic okey `<contractKey>_<month>_<source>_<itemSlug>` makes imports idempotent.
 * Write access: Cloud Functions only.
 */
export class CostEntryModel implements OkrModel {
  public okey = DEFAULT_KEY;
  public tenants: string[] = DEFAULT_TENANTS;
  public isArchived = false;

  public contractKey = '';                      // → contracts/{key}, the subscription
  public month = '';                            // 'yyyyMM', month of use
  public item = '';                             // line item, e.g. GCP 'Cloud Firestore'; '' = whole subscription
  public amount: MoneyModel | undefined;        // original currency, cents
  public amountChf = 0;                         // cents
  public fxRate = 1;                            // rate used (1 for CHF)
  public source: CostEntrySource = 'manual';
  public billKey = '';                          // → bills/{key} when source = 'bill'
  public importRef = '';                        // e.g. 'gcp-export:2026-12-06', 'csv:<documentKey>'
  public updatedAt = '';                        // StoreDateTime, server-stamped

  constructor(tenantId: string) {
    this.tenants = [tenantId];
  }
}

export const CostEntryCollection = 'cost-entries';
export const CostEntryModelName = 'costEntry';
