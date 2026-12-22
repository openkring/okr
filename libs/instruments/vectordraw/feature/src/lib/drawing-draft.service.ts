import { Injectable } from '@angular/core';

import { DrawingDraft, drawingDraftKey } from '@okr/instruments-vectordraw-util';

const DRAFT_DB = 'okr-drawing-drafts';
const DRAFT_STORE = 'drafts';

/**
 * Local drafts of drawings (spec 1.239 §6/§12): the editor autosaves here every few seconds, so unsaved strokes
 * survive a reload or a lost connection. One draft per drawing and user, removed after a version was written.
 * Best-effort: IndexedDB can be missing or blocked (private window, cleared site data) — then there is no draft,
 * the editor keeps working.
 */
@Injectable({
  providedIn: 'root',
})
export class DrawingDraftService {
  private dbPromise: Promise<IDBDatabase> | undefined;

  public async save(draft: DrawingDraft): Promise<void> {
    await this.run('readwrite', (store) => store.put(draft, drawingDraftKey(draft.drawingKey, draft.userKey)));
  }

  public async load(drawingKey: string, userKey: string): Promise<DrawingDraft | undefined> {
    const result = await this.run<DrawingDraft | undefined>('readonly', (store) => store.get(drawingDraftKey(drawingKey, userKey)));
    return result ?? undefined;
  }

  public async clear(drawingKey: string, userKey: string): Promise<void> {
    await this.run('readwrite', (store) => store.delete(drawingDraftKey(drawingKey, userKey)));
  }

  private async run<T>(mode: IDBTransactionMode, request: (store: IDBObjectStore) => IDBRequest): Promise<T | undefined> {
    if (typeof indexedDB === 'undefined') return undefined;
    try {
      const db = await this.open();
      return await new Promise<T>((resolve, reject) => {
        const tx = db.transaction(DRAFT_STORE, mode);
        const req = request(tx.objectStore(DRAFT_STORE));
        tx.oncomplete = () => resolve(req.result as T);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    } catch (error) {
      console.warn('DrawingDraftService: draft not accessible:', error);
      this.dbPromise = undefined;   // a blocked or closed database: try again next time
      return undefined;
    }
  }

  private open(): Promise<IDBDatabase> {
    this.dbPromise ??= new Promise((resolve, reject) => {
      const request = indexedDB.open(DRAFT_DB, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(DRAFT_STORE)) request.result.createObjectStore(DRAFT_STORE);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return this.dbPromise;
  }
}
