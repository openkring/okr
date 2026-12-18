import { Injector } from '@angular/core';
import { App } from '@capacitor/app';
import type { PluginListenerHandle } from '@capacitor/core';

import { outboxRetryDue } from '@okr/mobility-tracker-util';
import { JournalOutboxService } from '@okr/travel-journal-data-access';

const RETRY_INTERVAL_MS = 2 * 60 * 1000;

/**
 * The iPhone delivers waiting journal deliveries by itself once it is back online (spec 1.232 F2): on start, on app resume,
 * on the browser's `online` event and every two minutes. Silent (errors only logged). LAZY like track-journal-send: reached
 * only through `import()`, so the journal never enters the tracker's static graph. Returns the stop function.
 */
export function startJournalOutboxRetry(injector: Injector, tenantId: string, author: () => { personKey: string } | undefined): () => void {
  const outbox = injector.get(JournalOutboxService);
  let running = false;
  let stopped = false;

  const tick = async (): Promise<void> => {
    if (stopped) return;
    const me = author();
    if (!me) return;
    try {
      await outbox.load();
      if (!outboxRetryDue(outbox.pending().length, running) || !(await outbox.maybeOnline())) return;
      running = true;
      await outbox.deliverOnline(tenantId, me.personKey);
    } catch (error) {
      console.warn('track-journal-retry', error);
    } finally {
      running = false;
    }
  };
  const run = () => void tick();

  let resume: PluginListenerHandle | undefined;
  void App.addListener('resume', run).then((handle) => {
    if (stopped) void handle.remove();
    else resume = handle;
  }, () => undefined);
  window.addEventListener('online', run);
  const timer = setInterval(run, RETRY_INTERVAL_MS);
  run();

  return () => {
    stopped = true;
    clearInterval(timer);
    window.removeEventListener('online', run);
    void resume?.remove();
    resume = undefined;
  };
}
