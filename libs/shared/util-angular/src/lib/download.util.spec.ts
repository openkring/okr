import { DomSanitizer } from '@angular/platform-browser';
import { Capacitor } from '@capacitor/core';
import { Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import type { ToastController } from '@ionic/angular/lazy';
import { captureException } from '@sentry/angular';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setActivityAuditor, type AuditActivity } from '@okr/shared-util-core';
import { showToast } from './alert.util';
import {
    downloadCsvText,
    downloadFilesAsZip,
    downloadFromUrl,
    downloadTextFile,
    downloadToBrowser,
    exportCsv,
    generateDownloadURI,
    getExportFileName,
    needsFreshTap,
    rowsToCsv,
    saveExportFile,
    toCsvBlob,
    toCsvFileName,
    toSafeFileName
} from './download.util';

vi.mock('file-saver', () => ({
  saveAs: vi.fn()
}));

vi.mock('@capacitor/browser', () => ({
  Browser: {
    open: vi.fn()
  }
}));

vi.mock('@capacitor/filesystem', () => ({
  Directory: { Cache: 'CACHE' },
  Filesystem: { writeFile: vi.fn(), rmdir: vi.fn() }
}));

vi.mock('@capacitor/share', () => ({
  Share: { share: vi.fn() }
}));

vi.mock('@sentry/angular', () => ({
  captureException: vi.fn()
}));

vi.mock('firebase/storage', () => ({
  getDownloadURL: vi.fn(),
  ref: vi.fn(),
  deleteObject: vi.fn()
}));

vi.mock('./alert.util', () => ({
  error: vi.fn(),
  showToast: vi.fn()
}));

vi.mock('@okr/shared-config', () => ({
  STORAGE: {}
}));

vi.mock('@okr/shared-util-core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@okr/shared-util-core')>()),
  getTodayStr: vi.fn(() => '20240117'),
  DateFormat: { StoreDate: 'YYYYMMDD' }
}));

describe('download.util', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  describe('generateDownloadURI', () => {
    it('should generate a SafeUrl for given string and mime type', () => {
      const sanitizer = {
        bypassSecurityTrustUrl: vi.fn((url) => url)
      } as unknown as DomSanitizer;
      const result = generateDownloadURI(sanitizer, '{"a":1}', 'application/json');
      expect(sanitizer.bypassSecurityTrustUrl).toHaveBeenCalledWith(
        'data:application/json;charset=UTF-8,%7B%22a%22%3A1%7D'
      );
      expect(result).toBe('data:application/json;charset=UTF-8,%7B%22a%22%3A1%7D');
    });
  });

  describe('rowsToCsv', () => {
    it('joins cells with semicolon and rows with CRLF', () => {
      expect(rowsToCsv([['A', 'B'], ['1', '2']])).toBe('A;B\r\n1;2');
    });

    it('quotes cells containing the delimiter, quotes, or newlines (RFC 4180)', () => {
      expect(rowsToCsv([['a;b', 'c"d', 'e\nf']])).toBe('"a;b";"c""d";"e\nf"');
    });

    it('leaves umlauts untouched (UTF-8)', () => {
      expect(rowsToCsv([['Müller', 'Zürich']])).toBe('Müller;Zürich');
    });

    it('coerces null/undefined cells to empty strings', () => {
      expect(rowsToCsv([[null as unknown as string, undefined as unknown as string]])).toBe(';');
    });

    it('supports a custom delimiter', () => {
      expect(rowsToCsv([['a', 'b']], ',')).toBe('a,b');
      // a comma no longer forces quoting when the delimiter is a semicolon
      expect(rowsToCsv([['a,b']], ';')).toBe('a,b');
    });
  });

  describe('toCsvFileName', () => {
    it('normalizes .xlsx / .xls / .csv extensions to .csv', () => {
      expect(toCsvFileName('members.xlsx')).toBe('members.csv');
      expect(toCsvFileName('members.xls')).toBe('members.csv');
      expect(toCsvFileName('members.csv')).toBe('members.csv');
    });
    it('appends .csv when there is no recognized extension', () => {
      expect(toCsvFileName('members')).toBe('members.csv');
    });
  });

  describe('toSafeFileName', () => {
    it.each([
      ['Mitglieder Zürich.csv', 'Mitglieder Zürich.csv'],
      ['../../offline/a.pdf', '__.._offline_a.pdf'],
      ['..%2F..%5Ca.pdf', '__2F.._5Ca.pdf'],
      ['..', '_'],
      ['', 'download'],
    ])('%s → %s', (name, safe) => expect(toSafeFileName(name)).toBe(safe));

    it('keeps the extension of a name that is too long', () => {
      expect(toSafeFileName('a'.repeat(300) + '.pdf')).toMatch(/^a{146}\.pdf$/);
    });
  });

  describe('exportCsv', () => {
    it('downloads a .csv file via saveAs', async () => {
      const saveAs = (await import('file-saver')).saveAs;
      await exportCsv([['A', 'B'], ['1', '2']], 'test.xlsx', 'Sheet1');
      expect(saveAs).toHaveBeenCalledTimes(1);
      const [, name] = (saveAs as unknown as { mock: { calls: unknown[][] } }).mock.calls[0];
      expect(name).toBe('test.csv');
    });

    describe('in the native app', () => {
      const audit = { feature: 'membership', pii: true };
      let activities: AuditActivity[];

      beforeEach(() => {
        activities = [];
        setActivityAuditor((a) => activities.push(a));
        vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
        vi.mocked(Filesystem.writeFile).mockResolvedValue({ uri: 'file:///cache/test.csv' });
      });
      afterEach(() => {
        setActivityAuditor(undefined);
        vi.restoreAllMocks();
      });

      it('opens the share sheet with the file, as the web view ignores saveAs', async () => {
        const { saveAs } = await import('file-saver');
        vi.mocked(Share.share).mockResolvedValue({ activityType: '' });
        await exportCsv([['A'], ['1']], 'test.xlsx', undefined, audit);
        expect(Filesystem.writeFile).toHaveBeenCalledWith(expect.objectContaining({ path: 'shared-files/test.csv', directory: 'CACHE' }));
        expect(Filesystem.rmdir).toHaveBeenCalledWith({ path: 'shared-files', directory: 'CACHE', recursive: true });
        expect(Share.share).toHaveBeenCalledWith({ url: 'file:///cache/test.csv', title: 'test.csv' });
        expect(saveAs).not.toHaveBeenCalled();
        expect(activities).toHaveLength(1);
      });

      it('deletes the shared file a minute after the share', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
          vi.mocked(Share.share).mockResolvedValue({ activityType: '' });
          const done = exportCsv([['A']], 'x.csv', undefined, audit);
          await vi.waitFor(() => expect(Share.share).toHaveBeenCalled());
          await done;
          vi.mocked(Filesystem.rmdir).mockClear();
          await vi.advanceTimersByTimeAsync(60_000);
          await vi.waitFor(() => expect(Filesystem.rmdir).toHaveBeenCalledTimes(1));
        } finally {
          vi.useRealTimers();
        }
      });

      it('a name with a path stays in the folder of the shared files', async () => {
        vi.mocked(Share.share).mockResolvedValue({ activityType: '' });
        await exportCsv([['A']], '../../x.csv', undefined, audit);
        expect(Filesystem.writeFile).toHaveBeenCalledWith(expect.objectContaining({ path: 'shared-files/__.._x.csv' }));
      });

      it('closing the share sheet is no error and is not logged as an export', async () => {
        vi.mocked(Share.share).mockRejectedValue(new Error('Share canceled'));
        await expect(exportCsv([['A'], ['1']], 'test.csv', undefined, audit)).resolves.toBeUndefined();
        expect(activities).toHaveLength(0);
        expect(Filesystem.rmdir).toHaveBeenCalledTimes(2); // before the share and right after it was closed
      });

      it('Android cannot tell a closed sheet from a share, so the export is logged', async () => {
        vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('android');
        vi.mocked(Share.share).mockRejectedValue(new Error('Share canceled'));
        await exportCsv([['A'], ['1']], 'test.csv', undefined, audit);
        expect(activities).toHaveLength(1);
      });

      it('passes on any other failure', async () => {
        vi.mocked(Share.share).mockRejectedValue(new Error('Error sharing item'));
        await expect(exportCsv([['A'], ['1']], 'test.csv', undefined, audit)).rejects.toThrow('Error sharing item');
      });
    });
  });

  describe('saveExportFile', () => {
    const audit = { feature: 'trip', pii: true, rows: 3 };
    let activities: AuditActivity[];

    beforeEach(() => {
      activities = [];
      setActivityAuditor((a) => activities.push(a));
    });
    afterEach(() => {
      setActivityAuditor(undefined);
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });

    it('toCsvBlob starts with the BOM Excel needs', async () => {
      const reader = new FileReader(); // jsdom has no Blob.arrayBuffer
      const loaded = new Promise((resolve) => (reader.onload = resolve));
      reader.readAsArrayBuffer(toCsvBlob([['Boot'], ['Zürisee']]));
      await loaded;
      const bytes = new Uint8Array(reader.result as ArrayBuffer);
      expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    });

    it('saves directly with a mouse, even when the browser can share files', async () => {
      const saveAs = (await import('file-saver')).saveAs;
      vi.stubGlobal('matchMedia', () => ({ matches: false }));
      const share = vi.fn();
      vi.stubGlobal('navigator', { ...navigator, share, canShare: () => true });
      await saveExportFile(new Blob(['x']), 'a.json', 'json', audit);
      expect(saveAs).toHaveBeenCalledWith(expect.any(Blob), 'a.json');
      expect(share).not.toHaveBeenCalled();
      expect(activities).toEqual([{ type: 'export', kind: 'json', feature: 'trip', pii: true, rows: 3 }]);
    });

    it('opens the share sheet on a touch device and releases the object url', async () => {
      vi.stubGlobal('matchMedia', () => ({ matches: true }));
      const share = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal('navigator', { ...navigator, share, canShare: () => true });
      const blob = new Blob(['x'], { type: 'application/json' });
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, blob: () => Promise.resolve(blob) }));
      const revoke = vi.fn();
      vi.stubGlobal('URL', { createObjectURL: () => 'blob:x', revokeObjectURL: revoke });
      await saveExportFile(blob, 'a.json', 'json', audit);
      expect(share.mock.calls[0][0].files[0].name).toBe('a.json');
      expect(revoke).toHaveBeenCalledWith('blob:x');
    });

    it.each([
      ['closed', new DOMException('Abort', 'AbortError'), false, 0],
      ['used', undefined, true, 1],
    ])('a share sheet that was %s: reports whether the file was handed over, and logs only that', async (_, failure, saved, logged) => {
      vi.stubGlobal('matchMedia', () => ({ matches: true }));
      const share = failure ? vi.fn().mockRejectedValue(failure) : vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal('navigator', { ...navigator, share, canShare: () => true });
      const blob = new Blob(['x']);
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, blob: () => Promise.resolve(blob) }));
      vi.stubGlobal('URL', { createObjectURL: () => 'blob:x', revokeObjectURL: vi.fn() });
      expect(await saveExportFile(blob, 'a.json', 'json', audit)).toBe(saved);
      expect(activities).toHaveLength(logged);
    });

    it('needsFreshTap is true on a touch device', () => {
      vi.stubGlobal('matchMedia', () => ({ matches: true }));
      expect(needsFreshTap()).toBe(true);
    });
  });

/*   describe('downloadZipFile', () => {
    it('should create and download a zip file', async () => {
      const saveAs = (await import('file-saver')).saveAs;
      const zipMock = {
        file: vi.fn(),
        generateAsync: vi.fn().mockResolvedValue('blob')
      };
      (globalThis as any).JSZip = { default: vi.fn(() => zipMock) };

      await downloadZipFile('data', 'file.txt');
  await new Promise(setImmediate); // flush all microtasks
    //  expect(zipMock.file).toHaveBeenCalledWith('file.txt', 'data', { binary: true });
    //  expect(zipMock.generateAsync).toHaveBeenCalledWith({ type: 'blob' });
    //  expect(saveAs).toHaveBeenCalledWith('blob', 'file.txt.zip');
    });
  }); */

  describe('downloadTextFile', () => {
    it('should create and download a text file', async () => {
      const saveAs = (await import('file-saver')).saveAs;
      await downloadTextFile('hello world', 'hello.txt');
      expect(saveAs).toHaveBeenCalled();
    });
  });

  describe('downloadCsvText', () => {
    it('saves the text and reports its rows without the header', async () => {
      const activities: AuditActivity[] = [];
      setActivityAuditor((a) => activities.push(a));
      expect(await downloadCsvText('a,b\n1,2\n3,4', 'x.csv', { feature: 'finance', pii: true })).toBe(true);
      setActivityAuditor(undefined);
      expect(activities).toEqual([{ type: 'export', kind: 'csv', feature: 'finance', pii: true, rows: 2 }]);
    });
  });

  describe('downloadFromUrl', () => {
    let activities: AuditActivity[];
    const pdf = { ok: true, blob: async () => new Blob(['x'], { type: 'application/pdf' }) };
    beforeEach(() => {
      activities = [];
      setActivityAuditor((a) => activities.push(a));
    });
    afterEach(() => {
      setActivityAuditor(undefined);
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });

    it('saves the file under its name and reports it', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(pdf));
      const { saveAs } = await import('file-saver');
      expect(await downloadFromUrl('https://x/y', 'a.pdf', { feature: 'finance', pii: true })).toBe(true);
      expect(saveAs).toHaveBeenCalledWith(expect.any(Blob), 'a.pdf');
      expect(activities).toEqual([{ type: 'export', kind: 'pdf', feature: 'finance', pii: true, rows: 0 }]);
    });

    it('reports nothing without an audit', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(pdf));
      await downloadFromUrl('https://x/y', 'a.pdf');
      expect(activities).toHaveLength(0);
    });

    it.each([
      ['refused', () => Promise.resolve({ ok: false })],
      ['failed', () => Promise.reject(new Error('offline'))],
    ])('is false when the fetch %s, so the caller can open the url', async (_, answer) => {
      vi.stubGlobal('fetch', vi.fn(answer));
      expect(await downloadFromUrl('https://x/y', 'a.pdf')).toBe(false);
    });

    it('a closed share sheet counts as handled, but not as an export', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(pdf));
      vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
      vi.mocked(Filesystem.writeFile).mockResolvedValue({ uri: 'file:///a.pdf' });
      vi.mocked(Share.share).mockRejectedValue(new Error('Share canceled'));
      expect(await downloadFromUrl('https://x/y', 'a.pdf', { feature: 'finance', pii: true })).toBe(true);
      expect(activities).toHaveLength(0);
    });
  });

  describe('downloadToBrowser', () => {
    const toastController = {} as ToastController;

    it('should open browser with downloadUrl', async () => {
      const { Browser } = await import('@capacitor/browser');
      await downloadToBrowser(toastController, 'https://example.com/file');
      expect(Browser.open).toHaveBeenCalledWith({ url: 'https://example.com/file' });
      expect(showToast).not.toHaveBeenCalled();
    });

    it('should not open browser if url is undefined', async () => {
      const { Browser } = await import('@capacitor/browser');
      await downloadToBrowser(toastController, undefined);
      expect(Browser.open).not.toHaveBeenCalled();
    });

    it('calls Browser.open before its first await, so it stays inside the tap on iOS Safari', async () => {
      const { Browser } = await import('@capacitor/browser');
      void downloadToBrowser(toastController, 'https://example.com/file');
      expect(Browser.open).toHaveBeenCalledTimes(1);
    });

    it('tells the user and reports to Sentry when the open is rejected (SCS-E9)', async () => {
      const { Browser } = await import('@capacitor/browser');
      const rejection = new Error('Unable to display URL');
      vi.mocked(Browser.open).mockRejectedValueOnce(rejection);

      await expect(downloadToBrowser(toastController, 'blob:capacitor://localhost/1')).resolves.toBeUndefined();

      expect(showToast).toHaveBeenCalledWith(toastController, '@shared/ui.download.openFailed');
      expect(captureException).toHaveBeenCalledWith(rejection, expect.objectContaining({
        extra: { scheme: 'blob:' },
      }));
    });

    it('never reports the url itself, a download url can carry an access token', async () => {
      const { Browser } = await import('@capacitor/browser');
      vi.mocked(Browser.open).mockRejectedValueOnce(new Error('Unable to display URL'));

      await downloadToBrowser(toastController, 'tenant/scs/secret.jpg');

      expect(JSON.stringify(vi.mocked(captureException).mock.calls[0][1])).not.toContain('secret');
    });
  });


  describe('downloadFilesAsZip', () => {
    // A minimal JSZip stand-in: the assertions are about WHICH entries reach the archive and
    // under which names, not about zip encoding.
    const zipFile = vi.fn();
    const generateAsync = vi.fn(async () => new Blob(['zip']));
    vi.doMock('jszip', () => ({
      default: class { file = zipFile; generateAsync = generateAsync; }
    }));

    const okResponse = (body = 'x') => ({ ok: true, status: 200, blob: async () => new Blob([body]) });

    beforeEach(() => {
      zipFile.mockClear();
      generateAsync.mockClear();
    });

    it('returns without touching the archive when there is nothing to download', async () => {
      const result = await downloadFilesAsZip([], 'album');
      expect(result).toEqual({ zipped: 0, failed: [] });
      expect(generateAsync).not.toHaveBeenCalled();
    });

    it('zips every fetched entry and saves one archive', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => okResponse()));
      const { saveAs } = await import('file-saver');

      const result = await downloadFilesAsZip(
        [{ url: 'u1', fileName: 'a.jpg' }, { url: 'u2', fileName: 'b.jpg' }], 'album');

      expect(result.zipped).toBe(2);
      expect(result.failed).toEqual([]);
      expect(zipFile).toHaveBeenCalledTimes(2);
      expect(saveAs).toHaveBeenCalledTimes(1);
    });

    it('appends .zip only when the name does not already carry it', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => okResponse()));
      const { saveAs } = await import('file-saver');

      await downloadFilesAsZip([{ url: 'u', fileName: 'a.jpg' }], 'album');
      expect(vi.mocked(saveAs).mock.calls[0][1]).toBe('album.zip');

      vi.mocked(saveAs).mockClear();
      await downloadFilesAsZip([{ url: 'u', fileName: 'a.jpg' }], 'album.zip');
      expect(vi.mocked(saveAs).mock.calls[0][1]).toBe('album.zip');
    });

    it('suffixes duplicate file names instead of overwriting them inside the archive', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => okResponse()));

      await downloadFilesAsZip(
        [{ url: 'u1', fileName: 'a.jpg' }, { url: 'u2', fileName: 'a.jpg' }, { url: 'u3', fileName: 'a.jpg' }],
        'album');

      const names = zipFile.mock.calls.map((call) => call[0]);
      expect(names).toEqual(['a.jpg', 'a (2).jpg', 'a (3).jpg']);
    });

    it('skips an entry that cannot be fetched and reports it, still saving the rest', async () => {
      vi.stubGlobal('fetch', vi.fn(async (url: string) =>
        url === 'bad' ? { ok: false, status: 404 } : okResponse()));
      const { saveAs } = await import('file-saver');

      const result = await downloadFilesAsZip(
        [{ url: 'u1', fileName: 'a.jpg' }, { url: 'bad', fileName: 'gone.jpg' }], 'album');

      expect(result).toEqual({ zipped: 1, failed: ['gone.jpg'] });
      expect(saveAs).toHaveBeenCalledTimes(1);
    });

    it('saves nothing when every entry failed', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
      const { saveAs } = await import('file-saver');

      const result = await downloadFilesAsZip([{ url: 'u', fileName: 'a.jpg' }], 'album');

      expect(result).toEqual({ zipped: 0, failed: ['a.jpg'] });
      expect(saveAs).not.toHaveBeenCalled();
    });

    it('honours the cap so a huge folder cannot blow up the tab', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => okResponse()));

      const entries = Array.from({ length: 5 }, (_, i) => ({ url: `u${i}`, fileName: `f${i}.jpg` }));
      const result = await downloadFilesAsZip(entries, 'album', 2);

      expect(result.zipped).toBe(2);
      expect(zipFile).toHaveBeenCalledTimes(2);
    });
  });

  describe('getExportFileName', () => {
    it('should return formatted file name', () => {
      const result = getExportFileName('scsSrv_1234', 'xlsx');
      expect(result).toBe('20240117scsSrv_1234.xlsx');
    });
  });
});