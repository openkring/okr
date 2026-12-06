import { describe, expect, it, vi } from 'vitest';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActionSheetController, ModalController, ToastController } from '@ionic/angular';

import { ENV, IMAGE_REF_RESOLVER, STORAGE } from '@okr/shared-config';
import { ImageConfig, ImageType } from '@okr/shared-models';
import { UploadService } from '@okr/avatar-data-access';
import { ImageSourcePicker, ImageSourceResult, IMAGE_SOURCE_PICKER } from '@okr/content-image-picker-util';
import { SECTION_IMAGE_PICKER, SectionImagePicker } from '@okr/cms-section-util';

import { ImagesConfiguration } from './images-configuration';

const img = (url: string): ImageConfig => ({ label: url, type: ImageType.Image, url, actionUrl: '', altText: '', overlay: '' });

function setup(opts: { result?: ImageSourceResult; multiple: boolean; journal?: SectionImagePicker; existing?: ImageConfig[] }) {
  const pick = vi.fn<ImageSourcePicker['pick']>().mockResolvedValue(opts.result ?? { kind: 'none' });
  const uploadService = {
    pickFile: vi.fn(), pickMultipleFiles: vi.fn(),
    uploadFiles: vi.fn(async (entries: { fullPath: string }[]) => entries.map(e => `https://dl/${e.fullPath}`)),
    createAndSaveDocument: vi.fn(async () => 'doc1'), readImageCredit: vi.fn(async () => ''),
  };
  const providers: unknown[] = [
    { provide: ENV, useValue: { tenantId: 't', services: { imgixBaseUrl: 'https://imgix' } } },
    { provide: STORAGE, useValue: {} },
    { provide: IMAGE_REF_RESOLVER, useValue: null },
    { provide: UploadService, useValue: uploadService },
    { provide: ModalController, useValue: {} },
    { provide: ToastController, useValue: {} },
    { provide: ActionSheetController, useValue: {} },
    { provide: IMAGE_SOURCE_PICKER, useValue: { pick } },
  ];
  if (opts.journal) providers.push({ provide: SECTION_IMAGE_PICKER, useValue: opts.journal });
  TestBed.configureTestingModule({ providers: providers as never[] });
  // Vitest runs without the Angular compiler transform, so signal inputs cannot be bound through a fixture:
  // build the component in an injection context and replace its input signals with plain ones.
  const instance = TestBed.runInInjectionContext(() => new ImagesConfiguration());
  const cmp = instance as unknown as Record<string, unknown> & { addImages(): Promise<void>; images(): ImageConfig[] };
  Object.assign(cmp, {
    images: signal(opts.existing ?? []), storagePath: signal('tenant/x'), readOnly: signal(false), multiple: signal(opts.multiple),
    audience: signal('members'), i18n: signal({ image_upload: () => 'up' }), uploads: signal(true), requirePicker: signal(false),
    uniqueNames: signal(false), prefillAltText: signal(true), uploadTarget: signal(undefined), max: signal(undefined),
    currentUser: signal(undefined), kind: signal('image'),
  });
  return { cmp, pick, uploadService };
}

describe('ImagesConfiguration image source', () => {
  const two = [img('avatar:person.a'), img('avatar:person.b')];

  it('single slot: an album result keeps only the first and replaces the list', async () => {
    const { cmp, pick } = setup({ result: { kind: 'images', images: two }, multiple: false, existing: [img('old')] });
    await cmp.addImages();
    expect(pick).toHaveBeenCalledWith({ multiple: false, audience: 'members' });
    expect(cmp.images().map(i => i.url)).toEqual(['avatar:person.a']);
  });

  it('multiple: an album result is appended', async () => {
    const { cmp } = setup({ result: { kind: 'images', images: two }, multiple: true, existing: [img('old')] });
    await cmp.addImages();
    expect(cmp.images().map(i => i.url)).toEqual(['old', 'avatar:person.a', 'avatar:person.b']);
  });

  it('none leaves the list unchanged', async () => {
    const { cmp, uploadService } = setup({ result: { kind: 'none' }, multiple: true, existing: [img('old')] });
    await cmp.addImages();
    expect(cmp.images().map(i => i.url)).toEqual(['old']);
    expect(uploadService.uploadFiles).not.toHaveBeenCalled();
  });

  it('files are uploaded without opening a file dialog again', async () => {
    const file = new File(['x'], 'photo.jpg', { type: 'image/jpeg' });
    const { cmp, uploadService } = setup({ result: { kind: 'files', files: [file] }, multiple: true });
    await cmp.addImages();
    expect(uploadService.pickFile).not.toHaveBeenCalled();
    expect(uploadService.pickMultipleFiles).not.toHaveBeenCalled();
    expect(uploadService.uploadFiles).toHaveBeenCalledTimes(1);
    expect(cmp.images().map(i => i.url)).toEqual(['tenant/x/photo.jpg']);
  });

  it('single slot: several uploaded files keep only the first', async () => {
    const files = [new File(['a'], 'a.jpg', { type: 'image/jpeg' }), new File(['b'], 'b.jpg', { type: 'image/jpeg' })];
    const { cmp, uploadService } = setup({ result: { kind: 'files', files }, multiple: false, existing: [img('old')] });
    await cmp.addImages();
    expect(uploadService.uploadFiles.mock.calls[0][0]).toHaveLength(1);
    expect(cmp.images().map(i => i.url)).toEqual(['tenant/x/a.jpg']);
  });

  it('the journal picker keeps precedence over the source picker', async () => {
    const journal: SectionImagePicker = { pick: vi.fn(async () => [img('j1')]), thumbnailUrl: () => '' };
    const { cmp, pick } = setup({ multiple: true, journal });
    await cmp.addImages();
    expect(journal.pick).toHaveBeenCalled();
    expect(pick).not.toHaveBeenCalled();
    expect(cmp.images().map(i => i.url)).toEqual(['j1']);
  });
});
