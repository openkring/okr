import { describe, expect, it } from 'vitest';

import {
  cancelSecurityReport, finishSecurityReport, newSecurityReportState, reportFileName, securityReportView, startSecurityReport,
} from './security-report.util';
import type { SecurityReportResult, SecurityReportState } from './security-report.util';

const texts = { report_running: () => 'läuft', report_running_other: () => 'läuft für {event}' };
const result = (eventKey: string, sha256 = 'abc'): SecurityReportResult =>
  ({ eventKeys: [eventKey], fileName: 'a.zip', sha256, textKey: 'report_ready' });
const started = (eventKey: string, state = newSecurityReportState()) => startSecurityReport(state, eventKey, 'Massenlöschung') as SecurityReportState;

describe('reportFileName', () => {
  it('is the name the server gives the download', () => {
    expect(reportFileName('security/reports/1.zip')).toBe('forensik-bericht_1.zip');
    expect(reportFileName('')).toBe('');
  });
});

describe('the state of the reports', () => {
  it('starts one report at a time, and knows which event it belongs to', () => {
    const state = started('e1');
    expect(state.running).toEqual({ eventKey: 'e1', title: 'Massenlöschung' });
    expect(startSecurityReport(state, 'e1', 'x')).toBeUndefined();
    expect(startSecurityReport(state, 'e2', 'x')).toBeUndefined();
  });

  it('keeps the result of each event, and only the newest of the same event', () => {
    let state = finishSecurityReport(started('e1'), result('e1'));
    state = finishSecurityReport(started('e2', state), result('e2'));
    state = finishSecurityReport(started('e1', state), result('e1', 'def'));
    expect(state.running).toBeUndefined();
    expect(state.results).toEqual([result('e2'), result('e1', 'def')]);
  });

  it('drops the old result of an event when its next report starts', () => {
    const state = finishSecurityReport(started('e1'), result('e1'));
    expect(started('e1', state).results).toEqual([]);
    expect(started('e2', state).results).toEqual([result('e1')]);
  });
});

describe('cancelSecurityReport', () => {
  it('gives the event its earlier result back and lets the next report start', () => {
    const before = finishSecurityReport(started('e1'), result('e1'));
    expect(started('e1', before).results).toEqual([]);
    const state = cancelSecurityReport(before);
    expect(state).toEqual({ running: undefined, results: [result('e1')] });
    expect(startSecurityReport(state, 'e1', 'x')).toBeDefined();
  });
});

describe('securityReportView', () => {
  it('shows a result for its own event only', () => {
    const state = finishSecurityReport(started('e1'), result('e1'));
    expect(securityReportView(state, 'e1', texts)).toEqual({ isBlocked: false, isRunning: false, runningText: '', result: result('e1') });
    expect(securityReportView(state, 'e2', texts).result).toBeUndefined();
  });

  it('says for which event a report is running, and blocks every event', () => {
    const state = started('e1');
    expect(securityReportView(state, 'e1', texts)).toMatchObject({ isBlocked: true, isRunning: true, runningText: 'läuft' });
    expect(securityReportView(state, 'e2', texts)).toMatchObject({ isBlocked: true, isRunning: false, runningText: 'läuft für Massenlöschung' });
  });
});
