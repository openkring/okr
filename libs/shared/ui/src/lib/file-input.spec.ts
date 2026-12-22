import { beforeEach, describe, expect, it, vi } from 'vitest';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { FILE_SOURCE_PICKER, type FileSourcePicker } from '@okr/shared-config';
import { IMAGE_ACCEPT_ATTRIBUTE } from '@okr/shared-constants';
import type { FilePreset, FileSource } from '@okr/shared-util-core';

import { FileInput } from './file-input';

function setup(opts: { preset?: FilePreset; picker?: Partial<FileSourcePicker>; multiple?: boolean; max?: number; sources?: FileSource[]; accept?: string; mimeTypes?: string[] } = {}) {
  TestBed.configureTestingModule({
    providers: opts.picker ? [{ provide: FILE_SOURCE_PICKER, useValue: opts.picker }] : [],
  });
  const cmp = TestBed.runInInjectionContext(() => new FileInput());
  // Vitest runs without the Angular compiler transform: replace the signal inputs
  Object.assign(cmp, {
    i18n: signal({ name: 'f', label: 'Foto' }),
    preset: signal(opts.preset),
    sources: signal(opts.sources),
    max: signal(opts.max),
    multiple: signal(opts.multiple ?? false),
    accept: signal(opts.accept),
    mimeTypes: signal(opts.mimeTypes),
    readOnly: signal(false),
  });
  return cmp as FileInput & { usesPicker(): boolean; acceptAttribute(): string; onPickClick(): Promise<void>; pickedName(): string };
}

describe('FileInput with a preset', () => {
  beforeEach(() => TestBed.resetTestingModule());

  it('clicking the button calls pickFiles and sets files', async () => {
    const file = new File(['x'], 'a.jpg', { type: 'image/jpeg' });
    const pickFiles = vi.fn(async () => [file]);
    const cmp = setup({ preset: 'image', picker: { pickFiles }, multiple: true, max: 3, sources: ['upload', 'camera'] });
    expect(cmp['usesPicker']()).toBe(true);
    await cmp['onPickClick']();
    expect(pickFiles).toHaveBeenCalledWith({ preset: 'image', multiple: true, max: 3, sources: ['upload', 'camera'], mimeTypes: undefined });
    expect(cmp.files()).toEqual([file]);
  });

  it('names a single picked file, also in multiple mode', async () => {
    const file = new File(['x'], 'a.jpg', { type: 'image/jpeg' });
    const cmp = setup({ preset: 'image', picker: { pickFiles: vi.fn(async () => [file]) }, multiple: true });
    expect(cmp['pickedName']()).toBe('');
    await cmp['onPickClick']();
    expect(cmp['pickedName']()).toBe('a.jpg');
    cmp.files.set([file, new File(['y'], 'b.jpg', { type: 'image/jpeg' })]);
    expect(cmp['pickedName']()).toBe('');
  });

  it('a cancelled pick keeps the current files', async () => {
    const file = new File(['x'], 'a.jpg', { type: 'image/jpeg' });
    const cmp = setup({ preset: 'image', picker: { pickFiles: vi.fn(async () => []) } });
    cmp.files.set([file]);
    await cmp['onPickClick']();
    expect(cmp.files()).toEqual([file]);
  });

  it('without a provider the native input is used with the image accept attribute', () => {
    const cmp = setup({ preset: 'image' });
    expect(cmp['usesPicker']()).toBe(false);
    expect(cmp['acceptAttribute']()).toBe(IMAGE_ACCEPT_ATTRIBUTE);
  });

  it('without a preset the native input is used even with a provider', () => {
    const cmp = setup({ picker: { pickFiles: vi.fn() }, accept: 'application/pdf' });
    expect(cmp['usesPicker']()).toBe(false);
    expect(cmp['acceptAttribute']()).toBe('application/pdf');
  });

  it('a site list reaches the picker and the fallback accept attribute', async () => {
    const pickFiles = vi.fn(async () => []);
    const mimeTypes = ['message/rfc822', '.eml'];
    const cmp = setup({ preset: 'document', picker: { pickFiles }, mimeTypes });
    await cmp['onPickClick']();
    expect(pickFiles).toHaveBeenCalledWith(expect.objectContaining({ preset: 'document', mimeTypes }));
  });

  it('without a provider the site list is the accept attribute', () => {
    expect(setup({ preset: 'document', mimeTypes: ['message/rfc822', '.eml'] })['acceptAttribute']()).toBe('message/rfc822,.eml');
  });
});
