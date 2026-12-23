import { describe, expect, it, vi } from 'vitest';

vi.mock('@angular/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@angular/core')>();
  return { ...actual, inject: vi.fn(() => ({})) };
});
const { uploadToFirebaseStorage, attestAppCheck, deleteObject } = vi.hoisted(() => ({
  uploadToFirebaseStorage: vi.fn(),
  attestAppCheck: vi.fn(async () => 'ok'),
  deleteObject: vi.fn(),
}));
vi.mock('@okr/shared-config', () => ({
  ENV: 'ENV',
  attestAppCheck,
  isAttested: () => true,
  getBkStorage: async () => 'storage',
  uploadToFirebaseStorage,
}));
vi.mock('firebase/storage', () => ({
  ref: (_s: unknown, path: string) => path,
  getDownloadURL: async (path: string) => `https://dl/${path}`,
  deleteObject,
}));
vi.mock('@okr/shared-util-angular', () => ({ UPLOAD_PRESENTER: 'UPLOAD_PRESENTER' }));
vi.mock('@okr/content-document-data-access', () => ({ DocumentService: class {} }));
vi.mock('@okr/content-document-util', () => ({ buildDocumentModel: vi.fn() }));
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => false } }));
vi.mock('@capawesome/capacitor-file-picker', () => ({ FilePicker: {} }));
vi.mock('@angular/common/http', () => ({ HttpClient: class {} }));

import { UploadService } from './upload.service';

describe('UploadService quiet paths', () => {
  it('uploadFilesQuietly attests, uploads each file and returns the download URLs in order', async () => {
    uploadToFirebaseStorage.mockImplementation(async (path: string) => ({ task: Promise.resolve({ ref: path }) }));
    const service = new UploadService();
    const file = (n: string) => new File(['x'], n, { type: 'text/plain' });
    const urls = await service.uploadFilesQuietly([{ file: file('a.txt'), fullPath: 'p/a.txt' }, { file: file('b.txt'), fullPath: 'p/b.txt' }]);
    expect(urls).toEqual(['https://dl/p/a.txt', 'https://dl/p/b.txt']);
    expect(attestAppCheck).toHaveBeenCalledWith(undefined, true);
    expect(uploadToFirebaseStorage.mock.calls.map((c) => c[0])).toEqual(['p/a.txt', 'p/b.txt']);
  });

  it('uploadFilesQuietly rejects when one upload fails', async () => {
    uploadToFirebaseStorage.mockImplementation(async (path: string) => {
      if (path === 'p/b.txt') throw new Error('storage/unauthorized');
      return { task: Promise.resolve({ ref: path }) };
    });
    const service = new UploadService();
    const file = new File(['x'], 'a.txt');
    await expect(service.uploadFilesQuietly([{ file, fullPath: 'p/a.txt' }, { file, fullPath: 'p/b.txt' }])).rejects.toThrow('storage/unauthorized');
  });

  it('uploadFilesQuietly rejects only after every upload has settled (so a cleanup cannot race a running upload)', async () => {
    let slowDone = false;
    uploadToFirebaseStorage.mockImplementation(async (path: string) => {
      if (path === 'p/fast-fail') throw new Error('storage/unauthorized');
      await new Promise((r) => setTimeout(r, 20));
      slowDone = true;
      return { task: Promise.resolve({ ref: path }) };
    });
    const service = new UploadService();
    const file = new File(['x'], 'a.txt');
    await expect(service.uploadFilesQuietly([{ file, fullPath: 'p/fast-fail' }, { file, fullPath: 'p/slow' }])).rejects.toThrow('storage/unauthorized');
    expect(slowDone).toBe(true);
  });

  it('deleteFilesQuietly deletes every path and never rejects', async () => {
    deleteObject.mockImplementation(async (path: string) => {
      if (path === 'p/missing') throw new Error('storage/object-not-found');
    });
    await new UploadService().deleteFilesQuietly(['p/a', 'p/missing', 'p/c']);
    expect(deleteObject.mock.calls.map((c) => c[0])).toEqual(['p/a', 'p/missing', 'p/c']);
  });
});
