import { Injector, runInInjectionContext } from '@angular/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  listAll: vi.fn(), getMetadata: vi.fn(), getBlob: vi.fn(), deleteObject: vi.fn(),
  upload: vi.fn(), downloadFile: vi.fn(),
}));

vi.mock('firebase/storage', () => ({
  ref: (_storage: unknown, path: string) => path,
  listAll: h.listAll, getMetadata: h.getMetadata, getBlob: h.getBlob, deleteObject: h.deleteObject,
}));
vi.mock('@okr/shared-config', async () => {
  const { InjectionToken } = await import('@angular/core');
  return {
    ENV: new InjectionToken('ENV'),
    getBkStorage: vi.fn(async (bucket: string) => bucket),
    uploadToFirebaseStorage: h.upload,
  };
});
vi.mock('@okr/shared-util-angular', () => ({ downloadFile: h.downloadFile }));

import { ENV, getBkStorage } from '@okr/shared-config';
import { PersonDocumentService } from './person-document.service';

const DIR = 'tenant/scs/person/p1/documents';
const doc = { key: 'd1', name: 'Bestätigung.pdf', size: 3, uploadedAt: '' };

describe('PersonDocumentService', () => {
  let service: PersonDocumentService;

  beforeEach(() => {
    vi.clearAllMocks();
    const injector = Injector.create({ providers: [{ provide: ENV, useValue: { tenantId: 'scs' } }] });
    service = runInInjectionContext(injector, () => new PersonDocumentService());
  });

  it('lists the files of the person in the private bucket, newest first', async () => {
    h.listAll.mockResolvedValue({ items: ['a', 'b'] });
    h.getMetadata.mockImplementation(async (name: string) => ({ name, size: 1, timeCreated: name === 'a' ? '2026-01-01T00:00:00.000Z' : '2026-02-01T00:00:00.000Z' }));
    expect((await service.list('p1')).map((d) => d.key)).toEqual(['b', 'a']);
    expect(h.listAll).toHaveBeenCalledWith(DIR);
    expect(getBkStorage).toHaveBeenCalledWith('private');
  });

  it('uploads under a new id and keeps the file name as metadata', async () => {
    h.upload.mockResolvedValue({ task: Promise.resolve() });
    const file = new File(['x'], 'Bestätigung.pdf');
    await service.upload('p1', file);
    const [path, uploaded, bucket, metadata] = h.upload.mock.calls[0];
    expect(path).toMatch(new RegExp(`^${DIR}/[0-9a-f-]{36}$`));
    expect(uploaded).toBe(file);
    expect(bucket).toBe('private');
    expect(metadata).toEqual({ contentType: 'application/pdf', customMetadata: { name: 'Bestätigung.pdf' } });
  });

  it('fails when the upload fails', async () => {
    h.upload.mockResolvedValue({ task: Promise.reject(new Error('denied')) });
    await expect(service.upload('p1', new File(['x'], 'a.pdf'))).rejects.toThrow('denied');
  });

  it('downloads under the original name and releases the object url', async () => {
    URL.createObjectURL = vi.fn(() => 'blob:1');
    URL.revokeObjectURL = vi.fn();
    h.getBlob.mockResolvedValue(new Blob(['x']));
    await service.download('p1', doc);
    expect(h.getBlob).toHaveBeenCalledWith(`${DIR}/d1`);
    expect(h.downloadFile).toHaveBeenCalledWith('blob:1', 'Bestätigung.pdf');
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:1');
  });

  it('ignores a missing file on delete, but no other error', async () => {
    h.deleteObject.mockRejectedValueOnce({ code: 'storage/object-not-found' });
    await expect(service.delete('p1', doc)).resolves.toBeUndefined();
    h.deleteObject.mockRejectedValueOnce({ code: 'storage/unauthorized' });
    await expect(service.delete('p1', doc)).rejects.toEqual({ code: 'storage/unauthorized' });
  });
});
