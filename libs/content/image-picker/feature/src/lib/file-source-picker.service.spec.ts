import { Injector, runInInjectionContext } from '@angular/core';
import { ActionSheetController, ModalController, ToastController } from '@ionic/angular';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const platform = vi.fn(() => 'web');
vi.mock('@capacitor/core', () => ({ Capacitor: { getPlatform: () => platform(), isNativePlatform: () => platform() !== 'web' } }));
const chooseFromGallery = vi.fn();
const getPhoto = vi.fn();
vi.mock('@capacitor/camera', () => ({
  Camera: { chooseFromGallery: (...a: unknown[]) => chooseFromGallery(...a), getPhoto: (...a: unknown[]) => getPhoto(...a) },
  MediaTypeSelection: { Photo: 0, Video: 1 },
  CameraSource: { Camera: 'CAMERA' },
  CameraResultType: { Uri: 'uri' },
}));
vi.mock('@okr/avatar-data-access', () => ({ UploadService: class {} }));
vi.mock('@okr/shared-feature', () => ({ AppStore: class {} }));
vi.mock('@okr/shared-i18n', () => ({ I18nService: class {} }));
vi.mock('@okr/shared-util-angular', () => ({}));
class DocumentBrowserModal {}
vi.mock('./document-browser.modal', () => ({ DocumentBrowserModal }));
class ImageAlbumModal {}
vi.mock('./image-album.modal', () => ({ ImageAlbumModal }));

import { UploadService } from '@okr/avatar-data-access';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { IMAGE_MIMETYPES } from '@okr/shared-constants';
import { FileSourcePickerService } from './file-source-picker.service';

const file = (name: string) => new File(['x'], name, { type: 'image/jpeg' });
const photoResults = (n: number) => ({ results: Array.from({ length: n }, (_, i) => ({ webPath: `file:///p${i}.jpg` })) });

describe('FileSourcePickerService', () => {
  const create = vi.fn();
  const modalCreate = vi.fn();
  const toastCreate = vi.fn();
  const pickFile = vi.fn();
  const pickMultipleFiles = vi.fn();
  let user: unknown;

  const build = (): FileSourcePickerService => {
    const injector = Injector.create({
      providers: [
        { provide: ActionSheetController, useValue: { create } },
        { provide: ModalController, useValue: { create: modalCreate } },
        { provide: ToastController, useValue: { create: toastCreate } },
        { provide: UploadService, useValue: { pickFile, pickMultipleFiles } },
        { provide: AppStore, useValue: { fbUser: () => user } },
        {
          provide: I18nService,
          useValue: {
            translateAll: (keys: Record<string, string>) =>
              Object.fromEntries(Object.entries(keys).map(([k, v]) => [k, () => (k === 'limit_toast' ? 'max {max} dropped {dropped}' : v)])),
          },
        },
      ],
    });
    return runInInjectionContext(injector, () => new FileSourcePickerService());
  };

  beforeEach(() => {
    platform.mockReturnValue('web');
    user = { uid: 'u' };
    for (const m of [create, modalCreate, toastCreate, pickFile, pickMultipleFiles, chooseFromGallery, getPhoto]) m.mockReset();
    toastCreate.mockResolvedValue({ present: vi.fn() });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => ({ blob: async () => new Blob([url], { type: 'image/jpeg' }) })));
  });

  it('runs a single available source directly, synchronously, without an action sheet', () => {
    pickFile.mockResolvedValue(file('a.jpg'));
    const service = build();
    // svg offers only upload; the picker must be opened within this very call, not after an await
    void service.pick({ preset: 'svg', multiple: false });
    expect(pickFile).toHaveBeenCalledTimes(1);
    expect(create).not.toHaveBeenCalled();
  });

  it('returns the file of the single upload source', async () => {
    pickFile.mockResolvedValue(file('a.jpg'));
    const result = await build().pick({ preset: 'svg', multiple: false });
    expect(result.kind).toBe('files');
  });

  it('caps the gallery files at max and toasts once', async () => {
    platform.mockReturnValue('ios');
    chooseFromGallery.mockResolvedValue(photoResults(12));
    const service = build();
    let handler: (() => void) | undefined;
    create.mockImplementation(async ({ buttons }: { buttons: { text: string; handler?: () => void }[] }) => {
      handler = buttons.find((b) => b.text.includes('source_gallery'))?.handler;
      return { present: async () => handler?.(), onDidDismiss: async () => ({}) };
    });
    const result = await service.pick({ preset: 'image', multiple: true, max: 10 });
    expect(result.kind === 'files' && result.files).toHaveLength(10);
    expect(chooseFromGallery).toHaveBeenCalledWith(expect.objectContaining({ limit: 10 }));
    expect(toastCreate).toHaveBeenCalledTimes(1);
    expect(toastCreate).toHaveBeenCalledWith(expect.objectContaining({ message: 'max 10 dropped 2' }));
  });

  it('does not toast when nothing was dropped', async () => {
    pickMultipleFiles.mockResolvedValue([file('a.jpg')]);
    await build().pick({ preset: 'svg', multiple: true, max: 3 });
    expect(toastCreate).not.toHaveBeenCalled();
  });

  it('never offers storage to pickFiles', async () => {
    pickFile.mockResolvedValue(file('a.pdf'));
    // document offers upload + storage; pickFiles has no storage copy, so the dialog opens directly
    const files = await build().pickFiles({ preset: 'document', multiple: false });
    expect(create).not.toHaveBeenCalled();
    expect(files.map((f) => f.name)).toEqual(['a.pdf']);
  });

  const chooseStorage = () =>
    create.mockImplementation(async ({ buttons }: { buttons: { text: string; handler?: () => void }[] }) => ({
      present: async () => buttons.find((b) => b.text.includes('source_documents'))?.handler?.(),
      onDidDismiss: async () => ({}),
    }));
  const browserReturns = (data: unknown, role = 'confirm') =>
    modalCreate.mockResolvedValue({ present: vi.fn(), onDidDismiss: async () => ({ data, role }) });

  it('opens the document browser for the document preset and returns its documents', async () => {
    chooseStorage();
    browserReturns([{ okey: 'd1' }, { okey: 'd2' }]);
    const result = await build().pick({ preset: 'document', multiple: true, max: 5 });
    expect(modalCreate).toHaveBeenCalledWith(expect.objectContaining({
      component: DocumentBrowserModal, componentProps: { multiple: true, max: 5 },
    }));
    expect(result).toEqual({ kind: 'documents', documents: [{ okey: 'd1' }, { okey: 'd2' }] });
  });

  it('a dismissed document browser is none', async () => {
    chooseStorage();
    browserReturns(undefined, 'cancel');
    expect(await build().pick({ preset: 'document', multiple: false })).toEqual({ kind: 'none' });
  });

  it('caps the browsed documents at max', async () => {
    chooseStorage();
    browserReturns([{ okey: 'a' }, { okey: 'b' }, { okey: 'c' }]);
    const result = await build().pick({ preset: 'document', multiple: true, max: 2 });
    expect(result.kind === 'documents' && result.documents.map((d) => d.okey)).toEqual(['a', 'b']);
    expect(toastCreate).toHaveBeenCalledWith(expect.objectContaining({ message: 'max 2 dropped 1' }));
  });

  it('offers no document storage to an anonymous visitor', async () => {
    user = null;
    pickFile.mockResolvedValue(file('a.pdf'));
    await build().pick({ preset: 'document', multiple: false });
    expect(create).not.toHaveBeenCalled();
    expect(modalCreate).not.toHaveBeenCalled();
  });

  it('offers no storage to an anonymous visitor', async () => {
    user = null;
    pickFile.mockResolvedValue(file('a.jpg'));
    await build().pick({ preset: 'image', multiple: false });
    expect(create).not.toHaveBeenCalled();
  });

  it('keeps svg for the image preset when the hero scene lists it', async () => {
    user = null; // anonymous: upload is the only source, so the dialog opens directly
    pickMultipleFiles.mockResolvedValue([file('a.svg')]);
    const scene = [...IMAGE_MIMETYPES, 'image/svg+xml'];
    const result = await build().pick({ preset: 'image', multiple: true, audience: 'public', mimeTypes: scene });
    expect(result.kind).toBe('files');
    expect(pickMultipleFiles).toHaveBeenCalledWith(expect.arrayContaining(['image/svg+xml', 'image/png']));
  });

  it('a site list overrides the preset: the web dialog gets its bare extensions too', async () => {
    pickFile.mockResolvedValue(file('a.eml'));
    await build().pickFiles({ preset: 'document', multiple: false, mimeTypes: ['message/rfc822', '.eml'] });
    expect(pickFile).toHaveBeenCalledWith(['message/rfc822', '.eml']);
  });

  it('the apps get mime types only, any type = no filter', async () => {
    platform.mockReturnValue('ios');
    const service = build();
    create.mockImplementation(async ({ buttons }: { buttons: { text: string; handler?: () => void }[] }) => ({
      present: async () => buttons.find((b) => b.text.includes('source_upload'))?.handler?.(),
      onDidDismiss: async () => ({}),
    }));
    pickFile.mockResolvedValue(file('a.eml'));
    await service.pickFiles({ preset: 'document', multiple: false, mimeTypes: ['message/rfc822', '.eml'] });
    expect(pickFile).toHaveBeenLastCalledWith(['message/rfc822']);
    pickMultipleFiles.mockResolvedValue([file('a.bin')]);
    await service.pickFiles({ preset: 'document', multiple: true, mimeTypes: ['*/*'] });
    expect(pickMultipleFiles).toHaveBeenLastCalledWith([]);
  });

  it('document in the apps offers gallery and camera', async () => {
    platform.mockReturnValue('ios');
    let texts: string[] = [];
    create.mockImplementation(async ({ buttons }: { buttons: { text: string }[] }) => {
      texts = buttons.map((b) => b.text);
      return { present: async () => undefined, onDidDismiss: async () => ({}) };
    });
    await build().pick({ preset: 'document', multiple: true });
    expect(texts.some((t) => t.includes('source_gallery'))).toBe(true);
    expect(texts.some((t) => t.includes('source_camera'))).toBe(true);
    expect(texts.some((t) => t.includes('source_documents'))).toBe(true);
  });

  it('pickFiles resolves to files only', async () => {
    pickMultipleFiles.mockResolvedValue([file('a.jpg'), file('b.jpg')]);
    const files = await build().pickFiles({ preset: 'svg', multiple: true });
    expect(files.map((f) => f.name)).toEqual(['a.jpg', 'b.jpg']);
  });

  it('drops gallery photos the site list does not take, and says so', async () => {
    platform.mockReturnValue('ios');
    chooseFromGallery.mockResolvedValue(photoResults(2));
    const service = build();
    create.mockImplementation(async ({ buttons }: { buttons: { text: string; handler?: () => void }[] }) => ({
      present: async () => buttons.find((b) => b.text.includes('source_gallery'))?.handler?.(),
      onDidDismiss: async () => ({}),
    }));
    const result = await service.pick({ preset: 'document', multiple: true, mimeTypes: ['application/pdf'] });
    expect(result).toEqual({ kind: 'none' });
    expect(toastCreate).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('type_toast') }));
  });

  it('keeps gallery photos when the site takes any type', async () => {
    platform.mockReturnValue('ios');
    chooseFromGallery.mockResolvedValue(photoResults(2));
    const service = build();
    create.mockImplementation(async ({ buttons }: { buttons: { text: string; handler?: () => void }[] }) => ({
      present: async () => buttons.find((b) => b.text.includes('source_gallery'))?.handler?.(),
      onDidDismiss: async () => ({}),
    }));
    const result = await service.pick({ preset: 'document', multiple: true, mimeTypes: ['*/*'] });
    expect(result.kind === 'files' && result.files).toHaveLength(2);
    expect(toastCreate).not.toHaveBeenCalled();
  });

  it('a cancelled camera is none', async () => {
    platform.mockReturnValue('ios');
    getPhoto.mockRejectedValue(new Error('User cancelled photos app'));
    const service = build();
    create.mockImplementation(async ({ buttons }: { buttons: { text: string; handler?: () => void }[] }) => ({
      present: async () => buttons.find((b) => b.text.includes('source_camera'))?.handler?.(),
      onDidDismiss: async () => ({}),
    }));
    expect(await service.pick({ preset: 'image', multiple: false })).toEqual({ kind: 'none' });
  });

  const chooseSource = (label: string) =>
    create.mockImplementation(async ({ buttons }: { buttons: { text: string; handler?: () => void }[] }) => ({
      present: async () => buttons.find((b) => b.text.includes(label))?.handler?.(),
      onDidDismiss: async () => ({}),
    }));

  it('the video gallery shows videos, the image gallery photos', async () => {
    platform.mockReturnValue('ios');
    chooseFromGallery.mockResolvedValue({ results: [] });
    chooseSource('source_gallery');
    const service = build();
    await service.pick({ preset: 'video', multiple: false });
    expect(chooseFromGallery).toHaveBeenLastCalledWith(expect.objectContaining({ mediaType: 1 }));
    await service.pick({ preset: 'image', multiple: false });
    expect(chooseFromGallery).toHaveBeenLastCalledWith(expect.objectContaining({ mediaType: 0 }));
  });

  it('with no room left (max 0) it opens nothing and says so', async () => {
    platform.mockReturnValue('ios');
    const service = build();
    expect(await service.pick({ preset: 'image', multiple: true, max: 0 })).toEqual({ kind: 'none' });
    expect(await service.pickFiles({ preset: 'receipt', multiple: true, max: -1 })).toEqual([]);
    expect(create).not.toHaveBeenCalled();
    expect(pickFile).not.toHaveBeenCalled();
    expect(pickMultipleFiles).not.toHaveBeenCalled();
    expect(chooseFromGallery).not.toHaveBeenCalled();
    expect(toastCreate).toHaveBeenCalledTimes(2);
    expect(toastCreate).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('full_toast') }));
  });

  it('heads the sheet by what is added: image, document, or a neutral file', async () => {
    platform.mockReturnValue('ios');
    const headers: string[] = [];
    create.mockImplementation(async ({ header }: { header: string }) => {
      headers.push(header);
      return { present: async () => undefined, onDidDismiss: async () => ({}) };
    });
    const service = build();
    await service.pick({ preset: 'image', multiple: false });
    await service.pick({ preset: 'document', multiple: false });
    await service.pick({ preset: 'receipt', multiple: false });
    await service.pick({ preset: 'video', multiple: false });
    expect(headers).toEqual([
      expect.stringContaining('source_header'), expect.stringContaining('source_header_document'),
      expect.stringContaining('source_header_file'), expect.stringContaining('source_header_file'),
    ]);
    expect(headers[0]).not.toContain('source_header_');
  });

  it('a document pick narrowed to upload offers only the upload, even in the apps (vault, file transfer)', async () => {
    platform.mockReturnValue('ios');
    pickFile.mockResolvedValue(file('a.pdf'));
    const result = await build().pick({ preset: 'document', multiple: false, sources: ['upload'] });
    expect(create).not.toHaveBeenCalled();
    expect(modalCreate).not.toHaveBeenCalled();
    expect(chooseFromGallery).not.toHaveBeenCalled();
    expect(getPhoto).not.toHaveBeenCalled();
    expect(pickFile).toHaveBeenCalledTimes(1);
    expect(result.kind).toBe('files');
  });

  it('the sheet button starts the pick within its handler, before anything is awaited', async () => {
    pickMultipleFiles.mockResolvedValue([file('a.jpg')]);
    let handler: (() => void) | undefined;
    create.mockImplementation(async ({ buttons }: { buttons: { text: string; handler?: () => void }[] }) => {
      handler = buttons.find((b) => b.text.includes('source_upload'))?.handler;
      return { present: async () => undefined, onDidDismiss: () => new Promise<void>(() => undefined) };
    });
    void build().pick({ preset: 'image', multiple: true });
    await vi.waitFor(() => expect(handler).toBeDefined());
    expect(pickMultipleFiles).not.toHaveBeenCalled();
    handler?.();
    // the dialog call happens synchronously inside the handler (Safari's user activation)
    expect(pickMultipleFiles).toHaveBeenCalledTimes(1);
  });

  describe('clipboard', () => {
    const paste = (read: () => Promise<unknown>) => {
      vi.stubGlobal('navigator', { clipboard: { read } });
      chooseSource('source_clipboard');
    };
    const png = { types: ['image/png'], getType: async () => new Blob(['x'], { type: 'image/png' }) };
    afterEach(() => vi.unstubAllGlobals());

    it('returns the pasted image; a single pick keeps one', async () => {
      paste(async () => [png, png]);
      const result = await build().pick({ preset: 'image', multiple: false });
      expect(result.kind === 'files' && result.files.map((f) => f.type)).toEqual(['image/png']);
    });

    it('without an image it says so', async () => {
      paste(async () => []);
      expect(await build().pick({ preset: 'image', multiple: false })).toEqual({ kind: 'none' });
      expect(toastCreate).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('clipboard_empty') }));
    });

    it('a refused access says so', async () => {
      paste(async () => { throw Object.assign(new Error('no'), { name: 'NotAllowedError' }); });
      expect(await build().pickFiles({ preset: 'receipt', multiple: true })).toEqual([]);
      expect(toastCreate).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('clipboard_denied') }));
    });
  });

  it('caps the album selection at max', async () => {
    chooseSource('source_album');
    modalCreate.mockResolvedValue({ present: vi.fn(), onDidDismiss: async () => ({ data: [], role: 'cancel' }) });
    await build().pick({ preset: 'image', multiple: true, max: 3, audience: 'members' });
    expect(modalCreate).toHaveBeenCalledWith(expect.objectContaining({
      component: ImageAlbumModal, componentProps: { multiple: true, audience: 'members', max: 3 },
    }));
  });
});
