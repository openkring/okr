import { exportCsv } from '@okr/shared-util-angular';
import { ClockI18n, MeasurementEntry, measurementRows } from '@okr/instruments-clock-util';

export function formatLogDate(epochMs: number): string {
  return new Intl.DateTimeFormat('de-CH', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(epochMs));
}

/** «Messprotokoll als CSV»: one row per measurement, one column per lap. */
export async function exportMeasurementLog(log: MeasurementEntry[], i18n: ClockI18n): Promise<void> {
  const rows = measurementRows(log, {
    date: i18n.log_date(), name: i18n.log_name(), total: i18n.log_total(), lap: i18n.stopwatch_lap(),
  }, formatLogDate);
  await exportCsv(rows, i18n.log_fileName(), undefined, { feature: 'clock', pii: false });
}
