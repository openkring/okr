import { inject } from '@angular/core';
import { patchState, signalStore, withMethods, withState } from '@ngrx/signals';

import { StepUpRunner } from '@okr/auth-feature';
import { SecurityEventService } from '@okr/security-event-data-access';
import {
  cancelSecurityReport, finishSecurityReport, newSecurityReportState, reportFileName, securityReportErrorKey, SecurityReportResult, startSecurityReport,
} from '@okr/security-event-util';

/**
 * The forensic reports of this session (spec 1.228 §6.3). In root: a report takes minutes, and its checksum must still be
 * there when the detail is opened again. The detail modal may inject it, as it does not open the modal.
 */
export const SecurityReportStore = signalStore(
  { providedIn: 'root' },
  withState(newSecurityReportState()),
  withMethods((store, service = inject(SecurityEventService), stepUp = inject(StepUpRunner)) => ({
    /** Makes the report of an event and downloads it; does nothing while one is being made. `title` names the event. */
    async download(eventKey: string, title: string): Promise<void> {
      const before = { running: store.running(), results: store.results() };
      const started = startSecurityReport(before, eventKey, title);
      if (!started) return;
      patchState(store, started);
      const finish = (result: Omit<SecurityReportResult, 'eventKeys'>): void =>
        patchState(store, (state) => finishSecurityReport(state, { eventKeys: [eventKey], ...result }));
      let file = { fileName: '', sha256: '' };
      try {
        const report = await stepUp.run(() => service.exportReport(eventKey));
        if (!report) {
          patchState(store, cancelSecurityReport(before));
          return;
        }
        file = { fileName: reportFileName(report.path), sha256: report.sha256 };
        // before the download: the checksum must be there even if the download fails
        finish({ ...file, textKey: 'report_ready' });
        await service.downloadReport(report.downloadUrl);
      } catch (error) {
        // never the error itself: it could hold the signed link
        console.error('SecurityReportStore.download', (error as { code?: unknown } | undefined)?.code);
        finish({ ...file, textKey: file.sha256 ? 'report_open_failed' : securityReportErrorKey(error) });
      }
    },
  })),
);
