import { describe, expect, it } from 'vitest';

import { isIgnored } from './ignore';

describe('isIgnored', () => {
  it.each([
    '.DS_Store',
    'Vorstand/.DS_Store',
    'Icon\r',
    'a/Icon\r',
    '~$Budget.xlsx',
    'a/~$Budget.xlsx',
    '.~lock.Budget.xlsx#',
    'a/.~lock.x.odt#',
    'x.tmp',
    'a/b/download.tmp',
    'x.swp',
    '._Protokoll.docx',
    'a/._x',
    '.file-sync',
    '.file-sync/state.json',
    'a/.file-sync/x',
    '.FILE-SYNC/x',
    '.ds_store',
    '~$X.docx',
    'a.TMP',
    'B.SWP',
    '.~LOCK.x#',
    '.file-sync'.normalize('NFD'),
    'Icon\r',
  ])('ignores %j', (p) => {
    expect(isIgnored(p)).toBe(true);
  });

  it.each(['Protokoll.docx', 'Vorstand/Protokolle/2026-11.docx', 'Icon', 'tmp', 'a.tmp.docx', 'file-sync/x', 'my~$x.docx', 'Budget.swp.pdf'])('keeps %j', (p) => {
    expect(isIgnored(p)).toBe(false);
  });
});
