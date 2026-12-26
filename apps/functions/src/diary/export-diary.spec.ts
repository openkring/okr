import { describe, expect, it, vi } from 'vitest';

vi.mock('firebase-functions/v2', () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));

import { DiaryModel } from '@okr/shared-models';
import { DiaryExportContext } from '@okr/content-diary-util';
import { assertBacklogCaller, avatarSlug, loadExportContext, DiaryExportDeps, dryRunDeps, exportDiaryEntry, runDiaryBacklog, slugsByTarget, tripSlugOf } from './export-diary';

const OWNER = 'owner-uid';

/** An archive file as the converter wrote it (anonymised): nav line and footer must survive a patch. */
const ARCHIVE_FILE = `---
tags:
  - diary
date: 2026-08-16
status: final
location: Musterdorf ZH
people: [anna]
---

← [20260815diaryGestern](../20260815sa/20260815diaryGestern.md)

## Persönliche Gedanken

Ein Tag.

---
*Original: [20260816.pdf](20260816.pdf)*
`;
const ctx: DiaryExportContext = { personSlug: (a) => a.label, locationSlug: (a) => a.label, tripSlug: tripSlugOf };

function entry(patch: Partial<DiaryModel> = {}): DiaryModel {
  return {
    ...new DiaryModel('bka'), authorKey: OWNER, date: '20260816', scope: 'day', status: 'final',
    title: 'Sommerfest', text: 'Ein Tag.', ...patch,
  } as DiaryModel;
}

function deps(files: { id: string; name: string; mimeType: string }[] = [], download = '') {
  const d = {
    rootId: 'root',
    ownerUid: OWNER,
    ctx,
    getToken: vi.fn(async () => 'token'),
    ensureDayFolder: vi.fn(async () => ({ id: 'day', created: true })),
    listChildren: vi.fn(async () => files),
    downloadText: vi.fn(async () => download),
    uploadText: vi.fn(async () => 'file1'),
    writeFolderId: vi.fn(async () => undefined),
  };
  return d satisfies DiaryExportDeps;
}

const driveCalls = (d: ReturnType<typeof deps>) =>
  d.ensureDayFolder.mock.calls.length + d.listChildren.mock.calls.length + d.downloadText.mock.calls.length + d.uploadText.mock.calls.length;

describe('exportDiaryEntry — skips', () => {
  it('skips a foreign author without fetching a token', async () => {
    const d = deps();
    expect(await exportDiaryEntry(d, undefined, entry({ authorKey: 'someone' }), 'k')).toEqual({ status: 'skipped', reason: 'not-owner' });
    expect(d.getToken).not.toHaveBeenCalled();
  });

  it('skips an aggregate and an archived entry', async () => {
    const d = deps();
    expect((await exportDiaryEntry(d, undefined, entry({ scope: 'month', date: '20260800' }), 'k')).status).toBe('skipped');
    expect((await exportDiaryEntry(d, undefined, entry({ isArchived: true }), 'k')).status).toBe('skipped');
    expect(d.getToken).not.toHaveBeenCalled();
  });

  it('waits with an entry nobody has written in yet, and exports it with the first word', async () => {
    const blank = entry({ status: 'draft', title: '', text: '' });
    expect(await exportDiaryEntry(deps(), undefined, blank, 'k')).toEqual({ status: 'skipped', reason: 'untouched-draft' });
    expect((await exportDiaryEntry(deps(), blank, { ...blank, text: 'Ein Tag.' } as DiaryModel, 'k')).status).toBe('written');
  });

  it('skips an albumKeys-only write', async () => {
    const d = deps();
    const before = entry();
    expect(await exportDiaryEntry(d, before, { ...before, albumKeys: ['x'] } as DiaryModel, 'k')).toEqual({ status: 'skipped', reason: 'no-change' });
    expect(d.getToken).not.toHaveBeenCalled();
  });

  it('the driveFolderId write-back is a no-op', async () => {
    const d = deps();
    const before = entry();
    expect((await exportDiaryEntry(d, before, { ...before, driveFolderId: 'day' }, 'k')).status).toBe('skipped');
    expect(driveCalls(d)).toBe(0);
    expect(d.writeFolderId).not.toHaveBeenCalled();
  });

  it('a deleted entry leaves the file alone', async () => {
    const d = deps();
    expect(await exportDiaryEntry(d, entry(), undefined, 'k')).toEqual({ status: 'skipped', reason: 'deleted' });
    expect(driveCalls(d)).toBe(0);
  });
});

describe('exportDiaryEntry — writes', () => {
  it('creates folder and file for an app entry and writes the folder id once', async () => {
    const d = deps();
    expect(await exportDiaryEntry(d, undefined, entry(), 'k')).toEqual({ status: 'written', fileId: 'file1', created: true });
    expect(d.ensureDayFolder).toHaveBeenCalledWith('token', 'root', '20260816');
    expect(d.writeFolderId).toHaveBeenCalledTimes(1);
    expect(d.writeFolderId).toHaveBeenCalledWith('k', 'day');
    const [, target, text] = d.uploadText.mock.calls[0] as unknown as [string, { parentId: string; name: string }, string];
    expect(target).toEqual({ parentId: 'day', name: '20260816diarySommerfest.md' });
    expect(text).toContain('\nstatus: final\n');
    expect(text).toContain('## Persönliche Gedanken\n\nEin Tag.\n');
  });

  it('uses a stored folder id without walking the tree', async () => {
    const d = deps();
    await exportDiaryEntry(d, undefined, entry({ driveFolderId: 'known' }), 'k');
    expect(d.ensureDayFolder).not.toHaveBeenCalled();
    expect(d.writeFolderId).not.toHaveBeenCalled();
    expect(d.listChildren).toHaveBeenCalledWith('token', 'known');
  });

  it('patches one line of an archive file', async () => {
    const f0 = ARCHIVE_FILE;
    const d = deps([{ id: 'f0', name: '20260816diarySommerfest.md', mimeType: 'text/markdown' }], f0);
    const before = entry({ driveFolderId: 'day' });
    const result = await exportDiaryEntry(d, before, { ...before, status: 'draft' }, 'k');
    expect(result).toEqual({ status: 'written', fileId: 'file1', created: false });
    const [, target, text] = d.uploadText.mock.calls[0] as unknown as [string, { fileId: string }, string];
    expect(target).toEqual({ fileId: 'f0' });
    expect(text).toBe(f0.replace('\nstatus: final\n', '\nstatus: draft\n'));
  });

  it('does not upload an unchanged file', async () => {
    const f0 = ARCHIVE_FILE;
    const d = deps([{ id: 'f0', name: '20260816diarySommerfest.md', mimeType: 'text/markdown' }], f0);
    const before = entry({ driveFolderId: 'day', status: 'draft' });
    expect(await exportDiaryEntry(d, before, { ...before, status: 'final' }, 'k')).toEqual({ status: 'unchanged' });
    expect(d.uploadText).not.toHaveBeenCalled();
  });

  it('skips a folder with two diary files', async () => {
    const md = 'text/markdown';
    const d = deps([{ id: 'a', name: '20260816diary.md', mimeType: md }, { id: 'b', name: '20260816diaryKopie.md', mimeType: md }, { id: 'c', name: 'foto.jpg', mimeType: 'image/jpeg' }]);
    expect(await exportDiaryEntry(d, undefined, entry({ driveFolderId: 'day' }), 'k')).toEqual({ status: 'skipped', reason: 'ambiguous-file' });
    expect(d.uploadText).not.toHaveBeenCalled();
  });

  it('skips an ambiguous day folder', async () => {
    const d = deps();
    d.ensureDayFolder.mockResolvedValueOnce({ ambiguous: true } as never);
    expect(await exportDiaryEntry(d, undefined, entry(), 'k')).toEqual({ status: 'skipped', reason: 'ambiguous-folder' });
    expect(d.writeFolderId).not.toHaveBeenCalled();
  });

  it('a Drive error is logged and returned as skipped, not thrown', async () => {
    const d = deps();
    d.listChildren.mockRejectedValueOnce(new Error('drive list failed: 500'));
    expect(await exportDiaryEntry(d, undefined, entry({ driveFolderId: 'day' }), 'k')).toEqual({ status: 'skipped', reason: 'error:file' });
  });
});

describe('tripSlugOf', () => {
  it('takes the part after the last __', () => {
    expect(tripSlugOf('bka__travel__beispielreise')).toBe('beispielreise');
    expect(tripSlugOf('')).toBe('');
  });
});

describe('avatarSlug', () => {
  const alias = (alias: string, targetKey: string, extra = {}) => ({ space: 'person', alias, targetKey, isEnabled: true, isArchived: false, ...extra });
  const slugs = slugsByTarget([alias('Muster', 'person.p1'), alias('anna', 'person.p1'), alias('old', 'person.p2', { isEnabled: false })]);
  const person = (key: string, name1: string, name2 = '') => ({ key, name1, name2, label: '', modelType: 'person', type: '', subType: '' }) as never;

  it('prefers the alias equal to the name slug, else the first alias', () => {
    expect(avatarSlug(slugs, 'person', person('p1', 'Anna'))).toBe('anna');
    expect(avatarSlug(slugs, 'person', person('p1', 'Anna', 'Beispiel'))).toBe('anna');
  });

  it('falls back to the name slug for free text and a revoked alias', () => {
    expect(avatarSlug(slugs, 'person', person('', 'Carla Neu'))).toBe('carla-neu');
    expect(avatarSlug(slugs, 'person', person('p2', 'Dora'))).toBe('dora');
  });
});

describe('exportDiaryBacklog', () => {
  const day = (date: string, patch: Partial<DiaryModel> = {}) => ({ key: `d${date}`, model: entry({ date, ...patch }) });

  it('refuses any caller but the owner', () => {
    expect(() => assertBacklogCaller('someone', OWNER, { year: 2026, dryRun: true })).toThrow(/not available/);
    expect(() => assertBacklogCaller(undefined, OWNER, { year: 2026, dryRun: true })).toThrow(/not available/);
    expect(() => assertBacklogCaller(OWNER, '', { year: 2026, dryRun: true })).toThrow(/not available/);
    expect(() => assertBacklogCaller(OWNER, OWNER, { year: 1900, dryRun: true })).toThrow(/year/);
    expect(() => assertBacklogCaller(OWNER, OWNER, { year: 2026, dryRun: true })).not.toThrow();
  });

  it('dry run creates nothing and counts', async () => {
    const d = deps();
    const result = await runDiaryBacklog(dryRunDeps(d), [day('20260101'), day('20260102'), day('20260103', { authorKey: 'other' })]);
    expect(result).toEqual({ written: 2, created: 2, unchanged: 0, skipped: { 'not-owner': 1 } });
    expect(d.uploadText).not.toHaveBeenCalled();
    expect(d.writeFolderId).not.toHaveBeenCalled();
    expect(d.ensureDayFolder).not.toHaveBeenCalled();
  });

  it('a dry run looks the day folder up without creating it', async () => {
    const d = deps();
    const lookUp = vi.fn(async () => ({ id: 'day', created: false }));
    await runDiaryBacklog(dryRunDeps(d, lookUp), [day('20260101')]);
    expect(lookUp).toHaveBeenCalledWith('token', 'root', '20260101');
  });

  it('a year with an unchanged archive file reports it as unchanged', async () => {
    const d = deps([{ id: 'f0', name: '20260816diary.md', mimeType: 'text/markdown' }], ARCHIVE_FILE);
    const model = entry({ driveFolderId: 'day', title: '', locations: [{ key: '', name1: 'Musterdorf ZH', name2: '', label: 'Musterdorf ZH', modelType: 'location', type: '', subType: '' }],
      people: [{ key: '', name1: '', name2: 'anna', label: 'anna', modelType: 'person', type: '', subType: '' }] });
    expect(await runDiaryBacklog(d, [{ key: 'k', model }])).toEqual({ written: 0, created: 0, unchanged: 1, skipped: {} });
    expect(d.uploadText).not.toHaveBeenCalled();
  });
});

describe('exportDiaryEntry — out-of-order events (final review)', () => {
  it('generates the file from the current doc, not the event snapshot', async () => {
    const d = { ...deps(), readCurrent: vi.fn(async () => entry({ text: 'Neuester Stand.', driveFolderId: 'day' })) };
    await exportDiaryEntry(d, undefined, entry({ text: 'Alter Stand.' }), 'k');
    expect(d.readCurrent).toHaveBeenCalledWith('k');
    expect(d.ensureDayFolder).not.toHaveBeenCalled();
    const [, , text] = d.uploadText.mock.calls[0] as unknown as [string, unknown, string];
    expect(text).toContain('Neuester Stand.');
    expect(text).not.toContain('Alter Stand.');
  });

  it('skips when the doc was deleted or archived since the event', async () => {
    const gone = { ...deps(), readCurrent: vi.fn(async () => undefined) };
    expect(await exportDiaryEntry(gone, undefined, entry(), 'k')).toEqual({ status: 'skipped', reason: 'deleted' });
    const archived = { ...deps(), readCurrent: vi.fn(async () => entry({ isArchived: true })) };
    expect(await exportDiaryEntry(archived, undefined, entry(), 'k')).toEqual({ status: 'skipped', reason: 'archived' });
    expect(gone.uploadText).not.toHaveBeenCalled();
    expect(archived.uploadText).not.toHaveBeenCalled();
  });
});

describe('export — deferred minors', () => {
  it('skips an existing file without a readable frontmatter, never uploads', async () => {
    const crlf = ARCHIVE_FILE.replace(/\n/g, '\r\n');
    for (const text of [crlf, '# Nur ein Titel\n\nText.\n']) {
      const d = deps([{ id: 'f', name: '20260816diary.md', mimeType: 'text/markdown' }], text);
      expect(await exportDiaryEntry(d, entry(), entry({ status: 'draft' }), 'k')).toEqual({ status: 'skipped', reason: 'unparsed' });
      expect(d.uploadText).not.toHaveBeenCalled();
    }
  });

  it('finds the day folder again when the stored one is trashed and holds no diary file', async () => {
    const d = { ...deps(), folderAlive: vi.fn(async () => false) };
    const r = await exportDiaryEntry(d, undefined, entry({ driveFolderId: '1AbC-d_EfGh2345678901234567890xyz' }), 'k');
    expect(d.folderAlive).toHaveBeenCalledWith('token', '1AbC-d_EfGh2345678901234567890xyz');
    expect(d.ensureDayFolder).toHaveBeenCalled();
    expect(d.writeFolderId).toHaveBeenCalledWith('k', 'day');
    expect(r).toEqual({ status: 'written', fileId: 'file1', created: true });
  });

  it('does not check a stored folder that holds the diary file', async () => {
    const d = { ...deps([{ id: 'f', name: '20260816diary.md', mimeType: 'text/markdown' }], ARCHIVE_FILE), folderAlive: vi.fn(async () => true) };
    await exportDiaryEntry(d, entry(), entry({ status: 'draft', driveFolderId: '1AbC-d_EfGh2345678901234567890xyz' }), 'k');
    expect(d.folderAlive).not.toHaveBeenCalled();
  });

  it('stops the backlog before the deadline and names the date to resume from', async () => {
    let t = 0;
    const entries = ['20260101', '20260102', '20260103'].map((date) => ({ key: date, model: entry({ date }) }));
    const r = await runDiaryBacklog(deps(), entries, { deadline: 2, now: () => t++ });
    expect(r.written).toBe(2);
    expect(r.nextDate).toBe('20260103');
  });

  it('a backlog that finishes has no resume date', async () => {
    const r = await runDiaryBacklog(deps(), [{ key: 'a', model: entry() }], { deadline: 100, now: () => 0 });
    expect(r.nextDate).toBeUndefined();
  });

  it('accepts the new year once it has begun in Zurich, while UTC is still in the old one', () => {
    const now = new Date('2026-12-31T23:30:00Z');
    expect(() => assertBacklogCaller(OWNER, OWNER, { year: 2027, dryRun: true }, now)).not.toThrow();
    expect(() => assertBacklogCaller(OWNER, OWNER, { year: 2028, dryRun: true }, now)).toThrow();
  });

  it('accepts a resume date inside the year only', () => {
    expect(() => assertBacklogCaller(OWNER, OWNER, { year: 2026, dryRun: false, fromDate: '20260615' })).not.toThrow();
    expect(() => assertBacklogCaller(OWNER, OWNER, { year: 2026, dryRun: false, fromDate: '20250615' })).toThrow();
  });

  it('reads aliases with the filters of the existing composite index', async () => {
    const wheres: unknown[][] = [];
    const query = { where: (...a: unknown[]) => (wheres.push(a), query), get: async () => ({ docs: [] }) };
    await loadExportContext({ collection: () => query } as never, 'bka');
    expect(wheres).toEqual([['tenants', 'array-contains', 'bka'], ['isArchived', '==', false], ['space', 'in', ['person', 'location']]]);
  });
});
