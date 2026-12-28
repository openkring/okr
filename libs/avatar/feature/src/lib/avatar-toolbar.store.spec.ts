// The picker call of the avatar store (no rendering).
import { TestBed } from '@angular/core/testing';
import { ModalController } from '@ionic/angular';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@okr/avatar-data-access', () => ({ AvatarService: class AvatarService {}, UploadService: class UploadService {} }));
vi.mock('@okr/shared-feature', () => ({ AppStore: class AppStore {} }));
vi.mock('@okr/shared-i18n', () => ({ I18nService: class I18nService {} }));
vi.mock('@okr/shared-ui', () => ({ showZoomedImage: vi.fn() }));
vi.mock('@okr/shared-util-angular', () => ({ AlertService: class AlertService {} }));

import { AvatarService, UploadService } from '@okr/avatar-data-access';
import { FILE_SOURCE_PICKER } from '@okr/shared-config';
import { IMAGE_MIMETYPES } from '@okr/shared-constants';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { AlertService } from '@okr/shared-util-angular';
import { AvatarToolbarStore } from './avatar-toolbar.store';

describe('AvatarToolbarStore.uploadPhoto', () => {
  const pickFiles = vi.fn();
  const pickFile = vi.fn();

  function create(withPicker: boolean) {
    TestBed.configureTestingModule({
      providers: [
        AvatarToolbarStore,
        { provide: AppStore, useValue: { services: { imgixBaseUrl: () => '' } } },
        { provide: I18nService, useValue: { translateAll: () => new Proxy({}, { get: (_t, key) => () => String(key) }) } },
        { provide: UploadService, useValue: { pickFile } },
        { provide: AvatarService, useValue: { getRelStorageUrl: () => undefined, getAvatarUrl: () => '', getCachedStoragePath: () => null } },
        ...[ModalController, AlertService].map((provide) => ({ provide, useValue: {} })),
        ...(withPicker ? [{ provide: FILE_SOURCE_PICKER, useValue: { pickFiles, pick: vi.fn() } }] : []),
      ],
    });
    return TestBed.inject(AvatarToolbarStore);
  }

  beforeEach(() => {
    TestBed.resetTestingModule();
    pickFiles.mockReset();
    pickFile.mockReset();
  });

  it('resolves to the file the picker returned, asking for one image from upload, gallery and camera', async () => {
    const file = new File(['x'], 'a.png', { type: 'image/png' });
    pickFiles.mockResolvedValue([file]);
    await expect(create(true).uploadPhoto()).resolves.toBe(file);
    expect(pickFiles).toHaveBeenCalledWith({ preset: 'image', multiple: false, sources: ['upload', 'gallery', 'camera', 'clipboard'] });
    expect(pickFile).not.toHaveBeenCalled();
  });

  it('resolves to undefined when nothing was picked', async () => {
    pickFiles.mockResolvedValue([]);
    await expect(create(true).uploadPhoto()).resolves.toBeUndefined();
  });

  it('falls back to the plain image file pick when no picker is provided', async () => {
    const file = new File(['x'], 'a.png', { type: 'image/png' });
    pickFile.mockResolvedValue(file);
    await expect(create(false).uploadPhoto()).resolves.toBe(file);
    expect(pickFile).toHaveBeenCalledWith(IMAGE_MIMETYPES);
  });
});
