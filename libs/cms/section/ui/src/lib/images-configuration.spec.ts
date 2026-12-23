import { describe, expect, it, vi } from 'vitest';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActionSheetController, ModalController, ToastController } from '@ionic/angular';

import { ENV, FILE_SOURCE_PICKER, FileSourcePicker, FileSourceResult, IMAGE_REF_RESOLVER, STORAGE } from '@okr/shared-config';
import { ImageConfig, ImageType } from '@okr/shared-models';
import { matchesAccept } from '@okr/shared-util-core';
import { UploadService } from '@okr/avatar-data-access';
import { SECTION_IMAGE_PICKER, SectionImagePicker } from '@okr/cms-section-util';

import { ImagesConfiguration } from './images-configuration';

const img = (url: string): ImageConfig => ({ label: url, type: ImageType.Image, url, actionUrl: '', altText: '', overlay: '' });

function setup(opts: { result?: FileSourceResult; multiple: boolean; journal?: SectionImagePicker; existing?: ImageConfig[]; resolve?: (url: string) => string; variant?: 'list' | 'single'; max?: number }) {
  const toastCreate = vi.fn<(options: { message: string }) => Promise<{ present: () => void }>>(async () => ({ present: vi.fn() }));
  const pick = vi.fn<FileSourcePicker['pick']>().mockResolvedValue(opts.result ?? { kind: 'none' });
  const uploadService = {
    pickFile: vi.fn(), pickMultipleFiles: vi.fn(),
    uploadFiles: vi.fn(async (entries: { fullPath: string }[]) => entries.map(e => `https://dl/${e.fullPath}`)),
    createAndSaveDocument: vi.fn(async () => 'doc1'), readImageCredit: vi.fn(async () => ''),
  };
  const modalController = { create: vi.fn(async () => ({ present: vi.fn(), onWillDismiss: vi.fn(async () => ({})) })) };
  const sheet = { present: vi.fn(), onDidDismiss: vi.fn(async () => ({})) };
  const actionSheetController = { create: vi.fn(async (_options: { buttons: { data?: { action?: string } }[] }) => sheet) };
  const providers: unknown[] = [
    { provide: ENV, useValue: { tenantId: 't', services: { imgixBaseUrl: 'https://imgix' } } },
    { provide: STORAGE, useValue: async () => ({}) },
    { provide: IMAGE_REF_RESOLVER, useValue: opts.resolve ? { resolve: opts.resolve } : null },
    { provide: UploadService, useValue: uploadService },
    { provide: ModalController, useValue: modalController },
    { provide: ToastController, useValue: { create: toastCreate } },
    { provide: ActionSheetController, useValue: actionSheetController },
    { provide: FILE_SOURCE_PICKER, useValue: { pick } },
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
    uniqueNames: signal(false), prefillAltText: signal(true), uploadTarget: signal(undefined), max: signal(opts.max),
    currentUser: signal(undefined), kind: signal('image'), variant: signal(opts.variant ?? 'list'),
  });
  return { cmp, pick, uploadService, modalController, actionSheetController, toastCreate };
}

describe('ImagesConfiguration image source', () => {
  const two = [img('avatar:person.a'), img('avatar:person.b')];

  it('single slot: an album result keeps only the first and replaces the list', async () => {
    const { cmp, pick } = setup({ result: { kind: 'images', images: two }, multiple: false, existing: [img('old')] });
    await cmp.addImages();
    expect(pick).toHaveBeenCalledWith({ preset: 'image', multiple: false, max: undefined, audience: 'members', mimeTypes: undefined });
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

  it('max: files beyond the free slots are cut before uploading', async () => {
    const files = ['a', 'b', 'c'].map(n => new File([n], `${n}.jpg`, { type: 'image/jpeg' }));
    const { cmp, uploadService } = setup({ result: { kind: 'files', files }, multiple: true, existing: [img('old')], max: 3 });
    await cmp.addImages();
    expect(uploadService.uploadFiles.mock.calls[0][0]).toHaveLength(2);
    expect(cmp.images().map(i => i.url)).toEqual(['old', 'tenant/x/a.jpg', 'tenant/x/b.jpg']);
  });

  it('max: the picker is asked for the free slots only', async () => {
    const { cmp, pick } = setup({ result: { kind: 'none' }, multiple: true, existing: [img('old')], max: 3 });
    await cmp.addImages();
    expect(pick).toHaveBeenCalledWith(expect.objectContaining({ preset: 'image', multiple: true, max: 2 }));
  });

  it('documents are not images: the list stays unchanged', async () => {
    const { cmp, uploadService } = setup({ result: { kind: 'documents', documents: [] }, multiple: true, existing: [img('old')] });
    await cmp.addImages();
    expect(cmp.images().map(i => i.url)).toEqual(['old']);
    expect(uploadService.uploadFiles).not.toHaveBeenCalled();
  });

  it('max: a full list uploads nothing', async () => {
    const files = [new File(['a'], 'a.jpg', { type: 'image/jpeg' })];
    const { cmp, uploadService } = setup({ result: { kind: 'files', files }, multiple: true, existing: [img('o1'), img('o2')], max: 2 });
    await cmp.addImages();
    expect(uploadService.uploadFiles).not.toHaveBeenCalled();
    expect(cmp.images()).toHaveLength(2);
  });

  it('the journal picker keeps precedence over the source picker', async () => {
    const journal: SectionImagePicker = { pick: vi.fn(async () => [img('j1')]), thumbnailUrl: () => '', displayUrl: () => '' };
    const { cmp, pick } = setup({ multiple: true, journal });
    await cmp.addImages();
    expect(journal.pick).toHaveBeenCalled();
    expect(pick).not.toHaveBeenCalled();
    expect(cmp.images().map(i => i.url)).toEqual(['j1']);
  });
});

describe('ImagesConfiguration drop zone', () => {
  type Cmp = ReturnType<typeof setup>['cmp'] & {
    dropAccept(): string; onFilesRefused(r: { wrongType: number; overLimit: number }): Promise<void>;
  };

  it('the default list takes a HEIC, with an empty type or as image/heic', () => {
    const { cmp } = setup({ multiple: true });
    const accept = (cmp as Cmp).dropAccept();
    expect(matchesAccept(new File(['x'], 'IMG_1.HEIC', { type: '' }), accept)).toBe(true);
    expect(matchesAccept(new File(['x'], 'IMG_2.heic', { type: 'image/heic' }), accept)).toBe(true);
    expect(matchesAccept(new File(['x'], 'a.pdf', { type: 'application/pdf' }), accept)).toBe(false);
  });

  it('a refused drop is told with the picker texts', async () => {
    const { cmp, toastCreate } = setup({ multiple: true, max: 3, existing: [img('a')] });
    cmp['i18n'] = signal({ image_drop_type: () => 'type {dropped}', image_drop_limit: () => 'max {max} dropped {dropped}' });
    await (cmp as Cmp).onFilesRefused({ wrongType: 1, overLimit: 2 });
    expect(toastCreate).toHaveBeenCalledWith(expect.objectContaining({ message: 'type 1 max 2 dropped 2' }));
  });
});

describe('ImagesConfiguration with image references (1.200)', () => {
  const resolve = (url: string): string =>
    url === 'avatar:person.a' ? 'tenant/t/person/a/avatar/a.jpg' : url === 'icon:star' ? 'data:image/svg+xml;base64,AAAA' : url;
  type Cmp = ReturnType<typeof setup>['cmp'] & {
    thumbnailUrl(img: ImageConfig): string; openDetail(img: ImageConfig): Promise<void>; downloadImage(img: ImageConfig): Promise<void>;
    showActions(img: ImageConfig, index: number): Promise<void>; fileInfo(): string;
  };

  it('shows a resolved avatar through imgix and a bundled data: icon as is', () => {
    const cmp = setup({ multiple: true, resolve }).cmp as Cmp;
    expect(cmp.thumbnailUrl(img('avatar:person.a'))).toMatch(/^https:\/\/imgix\/tenant\/t\/person\/a\/avatar\/a\.jpg\?/);
    expect(cmp.thumbnailUrl(img('icon:star'))).toBe('data:image/svg+xml;base64,AAAA');
  });

  it('opens no storage detail for a reference', async () => {
    const { cmp, modalController } = setup({ multiple: false, resolve, variant: 'single', existing: [img('avatar:person.a')] });
    await (cmp as Cmp).openDetail(img('avatar:person.a'));
    expect(modalController.create).not.toHaveBeenCalled();
  });

  it('downloads nothing for a reference, and does not throw', async () => {
    const { cmp } = setup({ multiple: false, resolve, variant: 'single' });
    await expect((cmp as Cmp).downloadImage(img('avatar:person.a'))).resolves.toBeUndefined();
  });

  it('offers neither detail nor download for a reference in the action sheet', async () => {
    const { cmp, actionSheetController } = setup({ multiple: true, resolve, existing: [img('icon:star')] });
    cmp['i18n'] = signal(new Proxy({}, { get: () => () => 'x' }));
    await (cmp as Cmp).showActions(img('icon:star'), 0);
    const actions = actionSheetController.create.mock.calls[0][0].buttons.map((b) => b.data?.action);
    expect(actions).not.toContain('image.detail');
    expect(actions).not.toContain('image.download');
    expect(actions).toContain('image.delete');
  });

  it('single slot: shows the label of a reference instead of waiting for file metadata', () => {
    const { cmp } = setup({ multiple: false, resolve, variant: 'single', existing: [{ ...img('avatar:person.a'), label: 'Ann Muster' }] });
    expect((cmp as Cmp).fileInfo()).toBe('Ann Muster');
  });
});
