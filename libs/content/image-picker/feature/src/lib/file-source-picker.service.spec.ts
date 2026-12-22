import { Injector, runInInjectionContext } from '@angular/core';
import { ActionSheetController, ModalController, ToastController } from '@ionic/angular';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const platform = vi.fn(() => 'web');
vi.mock('@capacitor/core', () => ({ Capacitor: { getPlatform: () => platform(), isNativePlatform: () => platform() !== 'web' } }));
const chooseFromGallery = vi.fn();
const getPhoto = vi.fn();
vi.mock('@capacitor/camera', () => ({
  Camera: { chooseFromGallery: (...a: unknown[]) => chooseFromGallery(...a), getPhoto: (...a: unknown[]) => getPhoto(...a) },
  MediaTypeSelection: { Photo: 0 },
  CameraSource: { Camera: 'CAMERA' },
  CameraResultType: { Uri: 'uri' },
}));
vi.mock('@okr/avatar-data-access', () => ({ UploadService: class {} }));
vi.mock('@okr/shared-feature', () => ({ AppStore: class {} }));
vi.mock('@okr/shared-i18n', () => ({ I18nService: class {} }));
vi.mock('@okr/shared-util-angular', () => ({}));

import { UploadService } from '@okr/avatar-data-access';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { FILE_SOURCE_PICKER } from '@okr/shared-config';
import { IMAGE_MIMETYPES } from '@okr/shared-constants';
import { FileSourcePickerService } from './file-source-picker.service';
import { ImageSourcePickerService } from './image-source-picker.adapter';

const file = (name: string) => new File(['x'], name, { type: 'image/jpeg' });
const photoResults = (n: number) => ({ results: Array.from({ length: n }, (_, i) => ({ webPath: `file:///p${i}.jpg` })) });

describe('FileSourcePickerService', () => {
  const create = vi.fn();
  const toastCreate = vi.fn();
  const pickFile = vi.fn();
  const pickMultipleFiles = vi.fn();
  let user: unknown;

  const build = (): FileSourcePickerService => {
    const injector = Injector.create({
      providers: [
        { provide: ActionSheetController, useValue: { create } },
        { provide: ModalController, useValue: { create: vi.fn() } },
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
    for (const m of [create, toastCreate, pickFile, pickMultipleFiles, chooseFromGallery, getPhoto]) m.mockReset();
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

  it('never offers storage to pickFiles and to presets other than image', async () => {
    pickFile.mockResolvedValue(file('a.jpg'));
    const service = build();
    // document would offer upload + storage; storage is withheld until the document browser exists
    await service.pick({ preset: 'document', multiple: false });
    expect(create).not.toHaveBeenCalled();
    expect(pickFile).toHaveBeenCalled();
  });

  it('offers no storage to an anonymous visitor', async () => {
    user = null;
    pickFile.mockResolvedValue(file('a.jpg'));
    await build().pick({ preset: 'image', multiple: false });
    expect(create).not.toHaveBeenCalled();
  });

  it('keeps svg through the adapter when the hero scene lists it', async () => {
    user = null; // anonymous: upload is the only source, so the dialog opens directly
    pickMultipleFiles.mockResolvedValue([file('a.svg')]);
    const service = build();
    const injector = Injector.create({ providers: [{ provide: FILE_SOURCE_PICKER, useValue: service }] });
    const adapter = runInInjectionContext(injector, () => new ImageSourcePickerService());
    const scene = [...IMAGE_MIMETYPES, 'image/svg+xml'];
    const result = await adapter.pick({ multiple: true, audience: 'public', mimeTypes: scene } as never);
    expect(result.kind).toBe('files');
    expect(pickMultipleFiles).toHaveBeenCalledWith(expect.arrayContaining(['image/svg+xml', 'image/png']));
  });

  it('pickFiles resolves to files only', async () => {
    pickMultipleFiles.mockResolvedValue([file('a.jpg'), file('b.jpg')]);
    const files = await build().pickFiles({ preset: 'svg', multiple: true });
    expect(files.map((f) => f.name)).toEqual(['a.jpg', 'b.jpg']);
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
});
