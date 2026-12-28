import { describe, expect, it } from 'vitest';

import { DocumentModel, DocumentRendering } from '@okr/shared-models';

import { offlineMenuPlace,
  OfflineIndex, checkOfflineQuota, emptyOfflineIndex, estimateOfflineSize, formatOfflineSyncedAt, isOfflineFolderApp, offlineChildFolders, offlineFolderDocuments,
  offlineEntryFile, offlineEntryFiles, offlineExtraFileName, offlineTarget, parseOfflineIndex, serializeOfflineIndex, toOfflineModel, unstoredDocuments,
} from './offline-folder.util';

const MB = 1024 * 1024;
const GB = 1024 * MB;
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const PDF_RENDERING: DocumentRendering = {
  format: 'pdf', fullPath: 'r/b.pdf', mimeType: 'application/pdf', size: 7, generator: 'libreoffice',
};

function doc(over: Partial<DocumentModel>): DocumentModel {
  return Object.assign(new DocumentModel('scs'), { okey: 'd1' }, over);
}

const pdf10 = doc({ mimeType: 'application/pdf', fullPath: 'a/b.pdf', size: 10 });
const video = doc({ mimeType: 'video/mp4', fullPath: 'v.mp4', size: 5 });

const SAMPLE_INDEX: OfflineIndex = {
  version: 1,
  allowMobileData: true,
  folders: {
    f1: { name: 'F', parents: [], pinnedAt: '2026-12-21', syncedAt: '2026-12-21', subfolders: [], documents: ['d1'] },
  },
  documents: {
    d1: {
      model: toOfflineModel(pdf10), storedFormat: '', file: 'files/d1.pdf', bytes: 10, hash: 'h#orig', storedAt: '2026-12-21',
    },
  },
};

describe('isOfflineFolderApp', () => {
  it('opens the gate only for the three native apps', () => {
    expect(isOfflineFolderApp(true, 'org.bkaiser.kring')).toBe(true);
    expect(isOfflineFolderApp(true, 'org.bkaiser.scs')).toBe(false);
    expect(isOfflineFolderApp(false, 'org.bkaiser.bka')).toBe(false);
    expect(isOfflineFolderApp(true, undefined)).toBe(false);
  });
});

describe('offlineTarget', () => {
  it('stores a pdf and an image as the original', () => {
    expect(offlineTarget(doc({ mimeType: 'application/pdf', fullPath: 'a/b.pdf', size: 10 }))?.format).toBe('');
    expect(offlineTarget(doc({ mimeType: 'image/jpeg', fullPath: 'a/b.jpg' }))?.ext).toBe('jpg');
  });
  it('stores the pdf rendering of an office file', () => {
    const t = offlineTarget(doc({ mimeType: DOCX, fullPath: 'a/b.docx', renderings: [PDF_RENDERING] }));
    expect(t).toMatchObject({ format: 'pdf', path: 'r/b.pdf', ext: 'pdf', bytes: 7 });
  });
  it('falls back to the original office file without a rendering', () =>
    expect(offlineTarget(doc({ mimeType: DOCX, fullPath: 'a/b.docx' }))?.format).toBe(''));
  it('skips videos and links', () => {
    expect(offlineTarget(doc({ mimeType: 'video/mp4', fullPath: 'v.mp4' }))).toBeUndefined();
    expect(offlineTarget(doc({ mimeType: '', fullPath: '' }))).toBeUndefined();
  });
  it('hash changes with the format', () => {
    const d = doc({ mimeType: DOCX, fullPath: 'a/b.docx', hash: 'h' });
    expect(offlineTarget(d)?.hash).not.toBe(offlineTarget({ ...d, renderings: [PDF_RENDERING] })?.hash);
  });
  it('coalesces legacy docs without size or renderings', () => {
    const legacy = doc({ mimeType: DOCX, fullPath: 'a/b.docx' }) as Partial<DocumentModel>;
    delete legacy.size;
    delete legacy.renderings;
    expect(offlineTarget(legacy as DocumentModel)?.bytes).toBe(0);
  });
});

describe('quota', () => {
  it('confirms above 200 MB and refuses under 1 GB left', () => {
    expect(checkOfflineQuota(100 * MB, 10 * GB)).toBe('ok');
    expect(checkOfflineQuota(201 * MB, 10 * GB)).toBe('confirm');
    expect(checkOfflineQuota(100 * MB, GB + 99 * MB)).toBe('refuse');
  });
  it('counts skipped documents', () =>
    expect(estimateOfflineSize([pdf10, video])).toEqual({ files: 1, bytes: 10, skipped: 1 }));
});

describe('offline index', () => {
  it('parses garbage and other versions as an empty index', () => {
    expect(parseOfflineIndex('{x')).toEqual(emptyOfflineIndex());
    expect(parseOfflineIndex(JSON.stringify({ version: 2 }))).toEqual(emptyOfflineIndex());
    expect(parseOfflineIndex(undefined).allowMobileData).toBe(false);
  });
  it('round-trips an index', () =>
    expect(parseOfflineIndex(serializeOfflineIndex(SAMPLE_INDEX))).toEqual(SAMPLE_INDEX));
  it('toOfflineModel keeps only the picked fields', () => {
    expect(Object.keys(toOfflineModel(pdf10)).sort()).toEqual([
      'dateOfDocLastUpdate', 'description', 'folderKeys', 'fullPath', 'hash', 'index', 'mimeType', 'okey',
      'renderings', 'size', 'source', 'tags', 'title', 'type', 'url',
    ]);
  });
});

describe('parseOfflineIndex file names', () => {
  it('drops document entries whose file is not a safe offline file name', () => {
    const entry = (file: string) => ({ model: {}, storedFormat: '', file, bytes: 1, hash: 'h', storedAt: '' });
    const index = parseOfflineIndex(JSON.stringify({
      version: 1, allowMobileData: false, folders: {},
      documents: {
        a: entry('files/a.pdf'), b: entry('files/b'), c: entry('../../etc/passwd'),
        d: entry('files/../d.pdf'), e: entry('files/e.PDF'), f: { model: {} },
      },
    }));
    expect(Object.keys(index.documents)).toEqual(['a', 'b']);
  });
});


describe('formatOfflineSyncedAt', () => {
  it('formats a valid timestamp in the given language', () => {
    const iso = '2026-12-21T14:30:00';
    expect(formatOfflineSyncedAt(iso, 'de')).toBe(new Date(iso).toLocaleString('de-CH', { dateStyle: 'short', timeStyle: 'short' }));
    expect(formatOfflineSyncedAt(iso, 'fr')).toBe(new Date(iso).toLocaleString('fr-CH', { dateStyle: 'short', timeStyle: 'short' }));
  });

  it('falls back to German without a language', () => {
    const iso = '2026-12-21T14:30:00';
    expect(formatOfflineSyncedAt(iso, undefined)).toBe(formatOfflineSyncedAt(iso, 'de'));
  });

  it('returns an unparsable value unchanged', () => {
    expect(formatOfflineSyncedAt('kaputt', 'de')).toBe('kaputt');
  });
});

describe('offline sub-folders', () => {
  const stored = (okey: string, folderKeys: string[]) => ({
    model: toOfflineModel(doc({ okey, folderKeys, mimeType: 'application/pdf', fullPath: `${okey}.pdf` })),
    storedFormat: '' as const, file: `files/${okey}.pdf`, bytes: 1, hash: 'h', storedAt: '2026-12-22',
  });
  const index: OfflineIndex = {
    version: 1,
    allowMobileData: false,
    folders: {
      top: {
        name: 'Top', parents: [], pinnedAt: '', syncedAt: '', subfolders: ['b', 'a', 'deep'], documents: ['d0', 'd1', 'd2'],
        subfolderNames: { b: { name: 'Beta', parent: 'top' }, a: { name: 'Alpha', parent: 'top' }, deep: { name: 'Deep', parent: 'a' } },
      },
    },
    documents: { d0: stored('d0', ['top']), d1: stored('d1', ['a']), d2: stored('d2', ['deep']) },
  };

  it('lists the direct sub-folders by name', () => {
    expect(offlineChildFolders(index, 'top')).toEqual([{ okey: 'a', name: 'Alpha' }, { okey: 'b', name: 'Beta' }]);
    expect(offlineChildFolders(index, 'a')).toEqual([{ okey: 'deep', name: 'Deep' }]);
    expect(offlineChildFolders(index, 'deep')).toEqual([]);
  });

  it('lists nothing for an index written before sub-folder names were kept', () => {
    const old: OfflineIndex = { ...index, folders: { top: { ...index.folders['top'], subfolderNames: undefined } } };
    expect(offlineChildFolders(old, 'top')).toEqual([]);
  });

  it('returns the documents of a folder, with its sub-folders when recursive', () => {
    expect(offlineFolderDocuments(index, 'a', false).map(d => d.okey)).toEqual(['d1']);
    expect(offlineFolderDocuments(index, 'a', true).map(d => d.okey).sort()).toEqual(['d1', 'd2']);
    expect(offlineFolderDocuments(index, 'top', true).map(d => d.okey).sort()).toEqual(['d0', 'd1', 'd2']);
  });
});

describe('unstoredDocuments', () => {
  it('leaves out documents stored at their current version', () => {
    const current = doc({ okey: 'd1', mimeType: 'application/pdf', fullPath: 'a/b.pdf', size: 10, hash: 'h' });
    const changed = doc({ okey: 'd1', mimeType: 'application/pdf', fullPath: 'a/b.pdf', size: 10, hash: 'new' });
    const other = doc({ okey: 'd2', mimeType: 'application/pdf', fullPath: 'c.pdf', size: 3 });
    expect(unstoredDocuments(SAMPLE_INDEX, [current, other]).map(d => d.okey)).toEqual(['d2']);
    expect(unstoredDocuments(SAMPLE_INDEX, [changed]).map(d => d.okey)).toEqual(['d1']);
  });
});

describe('drawings (spec 1.239 §12)', () => {
  const svg: DocumentRendering = { format: 'svg', fullPath: 'd/v1.svg', mimeType: 'image/svg+xml', size: 50, generator: 'okr-drawing' };
  const png: DocumentRendering = { format: 'png', fullPath: 'd/v1.png', mimeType: 'image/png', size: 90, generator: 'okr-drawing' };
  const drawing = doc({ type: 'drawing', mimeType: 'application/json', fullPath: 'd/v1.okrdraw.json', size: 30, hash: 'h', renderings: [svg, png] });

  it('stores the SVG rendering with the native file as an extra file', () => {
    expect(offlineTarget(drawing)).toEqual({
      docKey: 'd1', format: 'svg', path: 'd/v1.svg', ext: 'svg', bytes: 50, hash: 'h#svg+orig',
      extra: [{ format: '', path: 'd/v1.okrdraw.json', ext: 'json', bytes: 30 }],
    });
    expect(estimateOfflineSize([drawing]).bytes).toBe(80);
  });

  it('stores only the original of a drawing without SVG rendering, and of a JSON file that is no drawing', () => {
    expect(offlineTarget({ ...drawing, renderings: [png] } as DocumentModel)?.extra).toBeUndefined();
    expect(offlineTarget({ ...drawing, type: 'other' } as DocumentModel)?.format).toBe('');
  });

  it('finds the files of an entry by format', () => {
    const entry = { model: {}, storedFormat: 'svg' as const, file: 'files/d1.svg', extraFiles: [{ format: '' as const, file: 'files/d1.orig.json' }], bytes: 1, hash: 'h', storedAt: '' };
    expect(offlineEntryFiles(entry as never)).toEqual(['files/d1.svg', 'files/d1.orig.json']);
    expect(offlineEntryFile(entry as never, '')).toBe('files/d1.orig.json');
    expect(offlineEntryFile(entry as never, 'svg')).toBe('files/d1.svg');
    expect(offlineEntryFile(entry as never, 'pdf')).toBeUndefined();
  });

  it('names extra files with a separator no docKey contains', () => {
    expect(offlineExtraFileName('d1', '', 'json')).toBe('files/d1.orig.json');
    expect(offlineExtraFileName('d1', 'svg', '')).toBe('files/d1.svg.bin');
    // the old `<docKey>-orig.json` collided with the main file of a JSON document keyed `<docKey>-orig`
    expect(offlineExtraFileName('a', '', 'json')).not.toBe('files/a-orig.json');
  });

  it('drops an entry with an extra file of the wrong shape or of another document when parsing', () => {
    const entry = (file: string) => ({ model: {}, storedFormat: 'svg', file: 'files/d1.svg', bytes: 1, hash: 'h', storedAt: '',
      extraFiles: [{ format: '', file }] });
    const raw = { version: 1, allowMobileData: false, folders: {}, documents: {
      ok: { ...entry('files/ok.orig.json'), file: 'files/ok.svg' },
      traversal: entry('../../etc/passwd'),
      legacy: entry('files/legacy-orig.json'),
      foreign: entry('files/ok.orig.json'),
      notArray: { ...entry(''), extraFiles: 'files/x.orig.json' },
    } };
    expect(Object.keys(parseOfflineIndex(JSON.stringify(raw)).documents)).toEqual(['ok']);
  });
});

describe('offlineMenuPlace', () => {
  it('shows nothing outside the native apps with the offline gate', () => {
    expect(offlineMenuPlace(false, 'c-documents', false)).toBe('none');
    expect(offlineMenuPlace(false, 'disable', false)).toBe('none');
    expect(offlineMenuPlace(false, 'disable', true)).toBe('none');
  });
  it('uses the list\'s context menu, a menu of its own when embedded, or the host\'s toolbar', () => {
    expect(offlineMenuPlace(true, 'c-documents', false)).toBe('menu');
    expect(offlineMenuPlace(true, 'disable', false)).toBe('own');
    expect(offlineMenuPlace(true, 'disable', true)).toBe('host');
  });
});
