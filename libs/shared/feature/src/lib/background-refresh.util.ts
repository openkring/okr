import { isSameValue } from '@okr/shared-models';

/** A read that has not answered after this long is given up: after a wake the connection may be dead. */
export const REFRESH_TIMEOUT_MS = 20_000;

/**
 * The refreshed list with every unchanged item kept as the SAME object, and `current` itself when
 * nothing changed at all. Signals compare by reference, so an open form or detail page built on an
 * unchanged item is left alone.
 */
export function keepUnchanged<T extends { okey: string }>(current: T[], fresh: T[]): T[] {
  const byKey = new Map(current.map(item => [item.okey, item]));
  const merged = fresh.map(item => {
    const known = byKey.get(item.okey);
    return known && isSameValue(known, item) ? known : item;
  });
  return merged.length === current.length && merged.every((item, i) => item === current[i]) ? current : merged;
}

export interface BackgroundRefreshOptions<T> {
  /** Reads the list from the server; must reject (not answer empty) when the read fails. */
  read: () => Promise<T[]>;
  /** The list shown now. */
  current: () => T[];
  /** Shows the refreshed list. Called only when something changed. */
  apply: (items: T[]) => void;
  now?: () => number;
  timeoutMs?: number;
}

/**
 * Keeps a list that is loaded once (no live listener) reasonably fresh: re-reads it in the
 * background, without a loading state, and only when the copy is older than the caller accepts.
 * A failed or late read changes nothing, so the list never empties because of a bad connection.
 */
export class BackgroundRefresh<T extends { okey: string }> {
  /** When the shown list was read; undefined = not loaded (yet), so there is nothing to refresh. */
  private loadedAt: number | undefined;
  /** Raised by every full load: a read started before it is outdated and must not be shown. */
  private generation = 0;
  private running: number | undefined;

  constructor(private readonly options: BackgroundRefreshOptions<T>) {}

  /** A full load starts (first load, another user, reload after an own write). */
  public loadStarted(): number {
    this.loadedAt = undefined;
    return ++this.generation;
  }

  /** The full load started as `generation` has answered. */
  public loadFinished(generation: number): void {
    if (generation === this.generation) this.loadedAt = this.now();
  }

  /** Re-reads the list when the copy is at least `minAgeMs` old. Never rejects. */
  public async refresh(minAgeMs: number): Promise<void> {
    const generation = this.generation;
    if (this.loadedAt === undefined || this.running === generation) return;
    const startedAt = this.now();
    if (startedAt - this.loadedAt < minAgeMs) return;
    this.running = generation;
    try {
      const fresh = await this.readInTime();
      if (generation !== this.generation) return;
      const current = this.options.current();
      const merged = keepUnchanged(current, fresh);
      if (merged !== current) this.options.apply(merged);
      this.loadedAt = startedAt;
    } catch (error) {
      console.warn('BackgroundRefresh: the list could not be refreshed; the loaded copy stays', error);
    } finally {
      if (this.running === generation) this.running = undefined;
    }
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  private async readInTime(): Promise<T[]> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), this.options.timeoutMs ?? REFRESH_TIMEOUT_MS);
    });
    try {
      return await Promise.race([this.options.read(), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}
