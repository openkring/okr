import { BehaviorSubject, Observable } from "rxjs";

/** Firestore documents saved as files on this device: `collection/key` -> data without `okey`. */
export type OfflineDocs = ReadonlyMap<string, Record<string, unknown>>;

const docs = new BehaviorSubject<OfflineDocs>(new Map());

/**
 * The saved documents, now and after every change; empty unless the member saved pages offline (spec 1.247).
 * They stand in for a document the Firestore cache has dropped, and only while the server cannot be asked:
 * the server and the cache always win.
 */
export const offlineDocs$: Observable<OfflineDocs> = docs.asObservable();

export function setOfflineDocs(saved: OfflineDocs): void {
  docs.next(saved);
}
