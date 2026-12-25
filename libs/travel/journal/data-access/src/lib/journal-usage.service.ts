import { Injectable, inject, signal } from '@angular/core';

import { addUsage, parseUsage, pruneUsage, usageDay, UsageDelta, UsageLog } from '@okr/travel-journal-util';

import { JournalDb } from './journal-db';

const META_USAGE = 'usage';

/**
 * The journal's own internet use per day on this device (spec 1.232 §5.3, revised 2026-12-25): information only.
 * One writer: every `add` is chained, so the sync service and the store's minute tick never overwrite each other.
 * Never throws — a failed read or write only loses the count.
 */
@Injectable({ providedIn: 'root' })
export class JournalUsageService {
  private readonly db = inject(JournalDb);
  private readonly logSignal = signal<UsageLog>({});
  private chain: Promise<void> = Promise.resolve();
  private loaded = false;

  public readonly log = this.logSignal.asReadonly();

  /** Reads the stored log once (later calls only wait for pending writes). */
  public load(): Promise<void> {
    return this.enqueue(async () => undefined);
  }

  public add(delta: UsageDelta, nowMs = Date.now()): Promise<void> {
    return this.enqueue(async (log) => {
      const today = usageDay(nowMs);
      return pruneUsage(addUsage(log, today, delta), today);
    });
  }

  private enqueue(step: (log: UsageLog) => Promise<UsageLog | undefined>): Promise<void> {
    this.chain = this.chain.then(async () => {
      try {
        if (!this.loaded) {
          this.logSignal.set(parseUsage(await this.db.getMeta(META_USAGE)));
          this.loaded = true;
        }
        const next = await step(this.logSignal());
        if (next && next !== this.logSignal()) {
          this.logSignal.set(next);
          await this.db.setMeta(META_USAGE, JSON.stringify(next));
        }
      } catch {
        // information only
      }
    });
    return this.chain;
  }
}
