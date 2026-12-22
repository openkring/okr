import { beforeEach, describe, expect, it, vi } from 'vitest';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { FileDropDirective } from './file-drop.directive';

const file = (name: string, type: string) => ({ name, type, size: 1 }) as File;

function setup(opts: { accept?: string; max?: number; disabled?: boolean } = {}) {
  const dir = TestBed.runInInjectionContext(() => new FileDropDirective());
  // Vitest runs without the Angular compiler transform: replace the signal inputs
  Object.assign(dir, {
    accept: signal(opts.accept ?? 'image/*,.heic'),
    max: signal(opts.max),
    disabled: signal(opts.disabled ?? false),
  });
  const emitted: File[][] = [];
  dir.filesDropped.subscribe((f) => emitted.push(f));
  const refused: { wrongType: number; overLimit: number }[] = [];
  dir.filesRefused.subscribe((r) => refused.push(r));
  return { dir, emitted, refused };
}

const dropEvent = (files: File[]) => ({
  preventDefault: vi.fn(),
  dataTransfer: { files, types: ['Files'] },
}) as unknown as DragEvent;

const pasteEvent = (files: File[]) => ({
  preventDefault: vi.fn(),
  clipboardData: { files },
}) as unknown as ClipboardEvent;

describe('FileDropDirective', () => {
  beforeEach(() => TestBed.resetTestingModule());

  it('drop keeps a HEIC without a mime type and filters out a PDF', () => {
    const { dir, emitted } = setup();
    const ev = dropEvent([file('a.heic', ''), file('b.pdf', 'application/pdf')]);
    dir.onDrop(ev);
    expect(emitted).toEqual([[expect.objectContaining({ name: 'a.heic' })]]);
    expect(ev.preventDefault).toHaveBeenCalled();
  });

  it('emits nothing when no dropped file passes the accept', () => {
    const { dir, emitted } = setup();
    dir.onDrop(dropEvent([file('b.pdf', 'application/pdf')]));
    expect(emitted).toEqual([]);
  });

  it('counts what a drop left out: wrong type and beyond max', () => {
    const { dir, emitted, refused } = setup({ max: 1 });
    dir.onDrop(dropEvent([file('a.png', 'image/png'), file('b.png', 'image/png'), file('c.pdf', 'application/pdf')]));
    expect(emitted).toHaveLength(1);
    expect(refused).toEqual([{ wrongType: 1, overLimit: 1 }]);
  });

  it('reports nothing refused when every file fits', () => {
    const { dir, refused } = setup();
    dir.onDrop(dropEvent([file('a.png', 'image/png')]));
    expect(refused).toEqual([]);
  });

  it('paste emits a pasted image', () => {
    const { dir, emitted } = setup();
    dir.onPaste(pasteEvent([file('image.png', 'image/png')]));
    expect(emitted).toHaveLength(1);
    expect(emitted[0][0].name).toBe('image.png');
  });

  it('paste of text (no files) is left alone', () => {
    const { dir, emitted } = setup();
    const ev = pasteEvent([]);
    dir.onPaste(ev);
    expect(emitted).toEqual([]);
    expect(ev.preventDefault).not.toHaveBeenCalled();
  });

  it('disabled emits nothing and does not swallow the event', () => {
    const { dir, emitted } = setup({ disabled: true });
    const ev = dropEvent([file('a.png', 'image/png')]);
    dir.onDrop(ev);
    dir.onPaste(pasteEvent([file('a.png', 'image/png')]));
    expect(emitted).toEqual([]);
    expect(ev.preventDefault).not.toHaveBeenCalled();
  });

  it('keeps only the first max files', () => {
    const { dir, emitted } = setup({ max: 2 });
    dir.onDrop(dropEvent([file('1.png', 'image/png'), file('2.png', 'image/png'), file('3.png', 'image/png')]));
    expect(emitted[0].map((f) => f.name)).toEqual(['1.png', '2.png']);
  });

  it('max of 0 (no free slots) emits nothing', () => {
    const { dir, emitted } = setup({ max: 0 });
    dir.onDrop(dropEvent([file('1.png', 'image/png')]));
    expect(emitted).toEqual([]);
  });

  it('an empty accept lets every file through (explicit: no filter)', () => {
    const { dir, emitted } = setup({ accept: '' });
    dir.onDrop(dropEvent([file('b.pdf', 'application/pdf')]));
    expect(emitted).toHaveLength(1);
  });

  it('marks itself active while files are dragged over and clears on leave or drop', () => {
    const { dir } = setup();
    const over = { preventDefault: vi.fn(), dataTransfer: { types: ['Files'] } } as unknown as DragEvent;
    dir.onDragOver(over);
    expect((dir as unknown as { active(): boolean }).active()).toBe(true);
    expect(over.preventDefault).toHaveBeenCalled();
    dir.onDragLeave({ relatedTarget: null, currentTarget: {} } as unknown as DragEvent);
    expect((dir as unknown as { active(): boolean }).active()).toBe(false);
    dir.onDragOver(over);
    dir.onDrop(dropEvent([]));
    expect((dir as unknown as { active(): boolean }).active()).toBe(false);
  });
});
