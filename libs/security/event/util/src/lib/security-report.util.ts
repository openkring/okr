import { fill } from '@okr/shared-util-core';

import type { SecurityEventPageI18n } from './security-event-i18n';

/** The state of the forensic reports made on `/operator/security` (spec 1.228 §6.3): pure transitions, kept by the store. */

export interface SecurityReportResult {
  /** the events the report is about; it is shown for these only */
  eventKeys: string[];
  /** '' without a file */
  fileName: string;
  /** of the file; '' without a file */
  sha256: string;
  /** how it ended */
  textKey: keyof SecurityEventPageI18n;
}

export interface SecurityReportState {
  /** the event whose report is being made; `title` names it for the user */
  running: { eventKey: string; title: string } | undefined;
  results: SecurityReportResult[];
}

export function newSecurityReportState(): SecurityReportState {
  return { running: undefined, results: [] };
}

/** The name the download gets: `exportSecurityReport` puts this prefix before the name of the stored file. */
export function reportFileName(path: string): string {
  const name = path.split('/').pop();
  return name ? `forensik-bericht_${name}` : '';
}

const without = (results: SecurityReportResult[], eventKeys: string[]): SecurityReportResult[] =>
  results.filter((r) => !r.eventKeys.some((key) => eventKeys.includes(key)));

/** Undefined while any report is being made: one at a time. */
export function startSecurityReport(state: SecurityReportState, eventKey: string, title: string): SecurityReportState | undefined {
  if (state.running) return undefined;
  return { running: { eventKey, title }, results: without(state.results, [eventKey]) };
}

export function finishSecurityReport(state: SecurityReportState, result: SecurityReportResult): SecurityReportState {
  return { running: undefined, results: [...without(state.results, result.eventKeys), result] };
}

/** The confirmation was cancelled: nothing runs, and the event has the result again that the start dropped. */
export function cancelSecurityReport(beforeStart: SecurityReportState): SecurityReportState {
  return { running: undefined, results: beforeStart.results };
}

export interface SecurityReportView {
  /** a report is being made, for this event or another one */
  isBlocked: boolean;
  /** it is the report of this event */
  isRunning: boolean;
  runningText: string;
  result: SecurityReportResult | undefined;
}

/** What the detail of one event shows. */
export function securityReportView(
  state: SecurityReportState, eventKey: string, texts: Record<'report_running' | 'report_running_other', () => string>,
): SecurityReportView {
  const { running, results } = state;
  const isRunning = running?.eventKey === eventKey;
  let runningText = '';
  if (running) runningText = isRunning ? texts.report_running() : fill(texts.report_running_other(), { event: running.title });
  return { isBlocked: !!running, isRunning, runningText, result: results.find((r) => r.eventKeys.includes(eventKey)) };
}
