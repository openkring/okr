import { describe, expect, it } from 'vitest';
import { ExternalDocModel } from '@okr/shared-models';
import { zurichStoreDateTime } from '@okr/shared-util-core';
import {
  EXTDOC_QUIET_MS,
  EXTDOC_RENEW_AHEAD_MS,
  UnsupportedFileError,
  dueForImport,
  exportPlan,
  needsRenewal,
  returnOrigin,
  snapshotTitle,
} from './external-doc.decide';

const NOW = Date.parse('2026-12-12T10:00:00Z');

function ref(over: Partial<ExternalDocModel> = {}): ExternalDocModel {
  return Object.assign(new ExternalDocModel(), over);
}
const changedAgo = (ms: number): string => zurichStoreDateTime(new Date(NOW - ms));

describe('exportPlan', () => {
  it.each(['document', 'spreadsheet', 'presentation', 'drawing'])('exports google %s as PDF', (t) => {
    expect(exportPlan(`application/vnd.google-apps.${t}`)).toEqual({ kind: 'export', mimeType: 'application/pdf' });
  });
  it('refuses a google form, folder and shortcut', () => {
    for (const t of ['form', 'folder', 'shortcut']) {
      expect(() => exportPlan(`application/vnd.google-apps.${t}`)).toThrow(UnsupportedFileError);
    }
  });
  it.each(['text/html', 'image/svg+xml', 'application/xhtml+xml', 'text/xml', 'application/octet-stream', 'text/plain', ''])(
    'refuses a %s upload (stored as its own content type otherwise)',
    (m) => {
      expect(() => exportPlan(m)).toThrow(UnsupportedFileError);
    },
  );

  it('downloads a pdf and a docx as they are', () => {
    expect(exportPlan('application/pdf')).toEqual({ kind: 'download', mimeType: 'application/pdf' });
    const docx = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    expect(exportPlan(docx)).toEqual({ kind: 'download', mimeType: docx });
  });
});

describe('dueForImport', () => {
  it('is false at 9 min 59 s and true at 10 min', () => {
    expect(dueForImport(ref({ pendingChangeAt: changedAgo(EXTDOC_QUIET_MS - 1000) }), NOW)).toBe(false);
    expect(dueForImport(ref({ pendingChangeAt: changedAgo(EXTDOC_QUIET_MS) }), NOW)).toBe(true);
    expect(dueForImport(ref({ pendingChangeAt: changedAgo(EXTDOC_QUIET_MS + 1000) }), NOW)).toBe(true);
  });
  it('is stable across the summer/winter time change', () => {
    const now = Date.parse('2026-10-25T01:30:00Z'); // 03:30 CET, right after the clocks went back
    const at = (ms: number) => zurichStoreDateTime(new Date(now - ms));
    expect(dueForImport(ref({ pendingChangeAt: at(EXTDOC_QUIET_MS - 1000) }), now)).toBe(false);
    expect(dueForImport(ref({ pendingChangeAt: at(EXTDOC_QUIET_MS) }), now)).toBe(true);
  });
  it('is false when autoImport is off, upstream is gone or nothing is pending', () => {
    const old = changedAgo(EXTDOC_QUIET_MS * 3);
    expect(dueForImport(ref({ pendingChangeAt: old, autoImport: false }), NOW)).toBe(false);
    expect(dueForImport(ref({ pendingChangeAt: old, upstreamGone: true }), NOW)).toBe(false);
    expect(dueForImport(ref({ pendingChangeAt: '' }), NOW)).toBe(false);
  });
});

describe('needsRenewal', () => {
  it('is true at 2 h 59 m left and false at 3 h 1 m', () => {
    expect(needsRenewal(ref({ watchExpiresAt: NOW + EXTDOC_RENEW_AHEAD_MS - 60_000 }), NOW)).toBe(true);
    expect(needsRenewal(ref({ watchExpiresAt: NOW + EXTDOC_RENEW_AHEAD_MS + 60_000 }), NOW)).toBe(false);
  });
  it('is true for an expired or never-set watch, false when gone or archived', () => {
    expect(needsRenewal(ref({ watchExpiresAt: NOW - 1 }), NOW)).toBe(true);
    expect(needsRenewal(ref({ watchExpiresAt: 0 }), NOW)).toBe(true);
    expect(needsRenewal(ref({ watchExpiresAt: 0, upstreamGone: true }), NOW)).toBe(false);
    expect(needsRenewal(ref({ watchExpiresAt: 0, isArchived: true }), NOW)).toBe(false);
  });
  it('is false without auto-import (no channel is kept or re-created for it)', () => {
    expect(needsRenewal(ref({ watchExpiresAt: 0, autoImport: false }), NOW)).toBe(false);
    expect(needsRenewal(ref({ watchExpiresAt: NOW - 1, autoImport: false }), NOW)).toBe(false);
  });
});

describe('returnOrigin', () => {
  const allowed = ['https://app.seeclub.org'];
  it('accepts an exact allowed origin', () => expect(returnOrigin('https://app.seeclub.org', allowed)).toBe('https://app.seeclub.org'));
  it('refuses an unknown origin', () => expect(returnOrigin('https://evil.example', allowed)).toBeUndefined());
  it('refuses a path, trailing slash, userinfo, query and non-https', () => {
    for (const r of [
      'https://app.seeclub.org/',
      'https://app.seeclub.org/x',
      'https://app.seeclub.org?a=1',
      'https://user@app.seeclub.org',
      'http://app.seeclub.org',
    ]) expect(returnOrigin(r, allowed)).toBeUndefined();
  });
  it('never throws on garbage', () => {
    expect(returnOrigin('', allowed)).toBeUndefined();
    expect(returnOrigin('not a url', allowed)).toBeUndefined();
  });
});

describe('snapshotTitle', () => {
  it('appends .pdf for an export and sanitises', () => {
    expect(snapshotTitle(ref({ title: 'Budget 2026 – Verein' }), { kind: 'export', mimeType: 'application/pdf' })).toBe('Budget-2026-Verein.pdf');
  });
  it('keeps the name of a download', () => {
    expect(snapshotTitle(ref({ title: 'Protokoll März.docx' }), { kind: 'download', mimeType: 'application/msword' })).toBe('Protokoll-Marz.docx');
  });
});
