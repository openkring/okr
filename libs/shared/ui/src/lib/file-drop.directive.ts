import { Directive, input, output, signal } from '@angular/core';

import { capFiles, matchesAccept } from '@okr/shared-util-core';

/** What a drop or paste left out: files of a type the host does not take, and files beyond its `max`. */
export interface FileDropRefusal {
  wrongType: number;
  overLimit: number;
}

/**
 * Drop and paste of files onto an element (spec 1.238 §6.4). Only files that pass `accept` are emitted
 * (a HEIC with an empty mime type passes on its extension), at most `max` of them, and nothing while
 * `disabled`. An empty `accept` is no filter: every file is emitted. Text pasted into a field is left alone.
 * Files left out are counted in `filesRefused`, so the host can tell the user.
 */
@Directive({
  selector: '[okrFileDrop]',
  host: {
    '[class.okr-drop-active]': 'active()',
    '(dragenter)': 'onDragOver($event)',
    '(dragover)': 'onDragOver($event)',
    '(dragleave)': 'onDragLeave($event)',
    '(drop)': 'onDrop($event)',
    '(paste)': 'onPaste($event)',
  },
})
export class FileDropDirective {
  /** the accepted types, as for `<input accept>` */
  public readonly accept = input('', { alias: 'okrFileDrop' });
  /** the most files taken per drop or paste; unset = no cap, 0 = nothing fits */
  public readonly max = input<number | undefined>();
  public readonly disabled = input(false);
  public readonly filesDropped = output<File[]>();
  /** emitted when a drop or paste left files out (wrong type or beyond `max`) */
  public readonly filesRefused = output<FileDropRefusal>();

  protected readonly active = signal(false);

  public onDragOver(ev: DragEvent): void {
    if (this.disabled() || !this.hasFiles(ev)) return;
    ev.preventDefault();
    this.active.set(true);
  }

  public onDragLeave(ev: DragEvent): void {
    // entering a child element also fires dragleave on the host: stay active then
    const host = ev.currentTarget as Node | null;
    const next = ev.relatedTarget as Node | null;
    if (next && host?.contains?.(next)) return;
    this.active.set(false);
  }

  public onDrop(ev: DragEvent): void {
    this.active.set(false);
    if (this.disabled() || !this.hasFiles(ev)) return;
    ev.preventDefault();
    this.emit(Array.from(ev.dataTransfer?.files ?? []));
  }

  public onPaste(ev: ClipboardEvent): void {
    if (this.disabled()) return;
    const files = Array.from(ev.clipboardData?.files ?? []);
    if (files.length === 0) return;
    ev.preventDefault();
    this.emit(files);
  }

  private hasFiles(ev: DragEvent): boolean {
    const dt = ev.dataTransfer;
    if (!dt) return false;
    return (dt.types ? Array.from(dt.types).includes('Files') : false) || (dt.files?.length ?? 0) > 0;
  }

  private emit(files: File[]): void {
    const accept = this.accept();
    const matching = files.filter((f) => matchesAccept(f, accept));
    const { kept, dropped } = capFiles(matching, this.max());
    if (kept.length > 0) this.filesDropped.emit(kept);
    const wrongType = files.length - matching.length;
    if (wrongType > 0 || dropped > 0) this.filesRefused.emit({ wrongType, overLimit: dropped });
  }
}
