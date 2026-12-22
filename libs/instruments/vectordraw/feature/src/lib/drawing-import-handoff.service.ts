import { Injectable } from '@angular/core';

/**
 * Carries a picked file from one editor to the editor of the drawing created for it («Als neue Zeichnung importieren»,
 * spec 1.239 §9.1): the file is picked first, then the new drawing is created and opened, and its editor imports the
 * file once its canvas has loaded. Root-provided because every editor page has its own `DrawingStore`.
 */
@Injectable({ providedIn: 'root' })
export class DrawingImportHandoff {
  private readonly pending = new Map<string, File>();

  public put(drawingKey: string, file: File): void {
    this.pending.set(drawingKey, file);
  }

  /** The file waiting for this drawing, once: it is removed when taken. */
  public take(drawingKey: string): File | undefined {
    const file = this.pending.get(drawingKey);
    this.pending.delete(drawingKey);
    return file;
  }
}
