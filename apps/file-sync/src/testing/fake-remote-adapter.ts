// apps/file-sync/src/testing/fake-remote-adapter.ts
//
// An in-memory RemoteAdapter for the engine tests: folders, documents, Storage objects and group
// admins, live listeners that fire synchronously on every change (like Firestore's latency
// compensation), a log of every write, and switches for refusals and outages. Never bundled: only
// spec files import it.
import { promises as fsp } from 'node:fs';

import { DocumentModel, FolderModel } from '@okr/shared-models';

import {
  type GroupRef,
  type RemoteAdapter,
  RemoteRefusedError,
  RemoteUnavailableError,
  type WhoAmI,
} from '../remote/remote-adapter';

export type WriteOp = 'upload' | 'createDocument' | 'patchDocument' | 'createFolder' | 'patchFolder' | 'groupAdminDelete' | 'groupAdminRenameFolder';

export interface WriteLog {
  op: WriteOp;
  key: string;
  data?: unknown;
}

export class FakeRemoteAdapter implements RemoteAdapter {
  public readonly folders = new Map<string, FolderModel>();
  public readonly docs = new Map<string, DocumentModel>();
  public readonly blobs = new Map<string, Buffer>();
  public readonly groupAdmins = new Map<string, string[]>();
  /** What `readAlbumRoots` returns. */
  public albumRoots: string[] = [];
  public groups: GroupRef[] = [];
  /** What a server read of the memberships returns; defaults to `groups`. */
  public serverGroups?: GroupRef[];
  public readonly writes: WriteLog[] = [];
  public readonly downloads: string[] = [];
  /** Return true to make the backend refuse that write (RemoteRefusedError). */
  public refuse: (op: WriteOp, key: string) => boolean = () => false;
  /** Runs before each write (may throw, e.g. RemoteUnavailableError for an outage part-way). */
  public beforeWrite?: (op: WriteOp, key: string) => void;
  /** Runs during a download, before the object is written (e.g. the person saves the file meanwhile). */
  public onDownload?: (fullPath: string) => void | Promise<void>;
  /** While true, every call fails with RemoteUnavailableError (App Check outage). */
  public unavailable = false;
  private folderCbs = new Set<(f: FolderModel[]) => void>();
  private docCbs = new Set<(d: DocumentModel[]) => void>();
  private groupCbs = new Set<(g: GroupRef[]) => void>();
  private nextFolderId = 1;
  private errorCbs = new Set<(error: Error) => void>();
  /** How often the engine dropped the remembered sign-in (`reset`). */
  public resets = 0;

  public constructor(
    public me: WhoAmI,
    public readonly tenantId: string,
  ) {}

  // ─── test helpers ───────────────────────────────────────────────────────────────────────

  public putFolder(folder: FolderModel): void {
    this.folders.set(folder.okey, folder);
    this.emitFolders();
  }

  public putDoc(doc: DocumentModel, content?: string | Buffer): void {
    this.docs.set(doc.okey, doc);
    if (content !== undefined) this.blobs.set(doc.fullPath, Buffer.from(content));
    this.emitDocs();
  }

  public setGroups(groups: GroupRef[]): void {
    this.groups = groups;
    for (const cb of this.groupCbs) cb([...groups]);
  }

  /** Every live listener fails (e.g. the session expired). */
  public failListeners(error: Error): void {
    for (const cb of [...this.errorCbs]) cb(error);
  }

  public writeOps(): string[] {
    return this.writes.map((w) => `${w.op}:${w.key}`);
  }

  private emitFolders(): void {
    const live = [...this.folders.values()].filter((f) => !f.isArchived && f.tenants.includes(this.tenantId)).map((f) => ({ ...f }));
    for (const cb of this.folderCbs) cb(live);
  }

  private emitDocs(): void {
    const live = [...this.docs.values()].filter((d) => !d.isArchived && d.tenants.includes(this.tenantId)).map((d) => ({ ...d }));
    for (const cb of this.docCbs) cb(live);
  }

  private check(): void {
    if (this.unavailable) throw new RemoteUnavailableError();
  }

  private write(op: WriteOp, key: string, data?: unknown): void {
    this.check();
    this.beforeWrite?.(op, key);
    if (this.refuse(op, key)) throw new RemoteRefusedError();
    this.writes.push({ op, key, data });
  }

  // ─── RemoteAdapter ──────────────────────────────────────────────────────────────────────

  public async whoAmI(): Promise<WhoAmI> {
    this.check();
    return this.me;
  }

  public reset(): void {
    this.resets++;
  }

  public watchFolders(cb: (f: FolderModel[]) => void, onError?: (error: Error) => void): () => void {
    this.folderCbs.add(cb);
    if (onError) this.errorCbs.add(onError);
    this.emitFolders();
    return () => {
      this.folderCbs.delete(cb);
      if (onError) this.errorCbs.delete(onError);
    };
  }

  public watchDocs(cb: (d: DocumentModel[]) => void, onError?: (error: Error) => void): () => void {
    this.docCbs.add(cb);
    if (onError) this.errorCbs.add(onError);
    this.emitDocs();
    return () => {
      this.docCbs.delete(cb);
      if (onError) this.errorCbs.delete(onError);
    };
  }

  public watchMyGroups(cb: (g: GroupRef[]) => void, onError?: (error: Error) => void): () => void {
    this.groupCbs.add(cb);
    if (onError) this.errorCbs.add(onError);
    cb([...this.groups]);
    return () => {
      this.groupCbs.delete(cb);
      if (onError) this.errorCbs.delete(onError);
    };
  }

  public async readMyGroups(): Promise<GroupRef[]> {
    this.check();
    return [...(this.serverGroups ?? this.groups)];
  }

  public async download(fullPath: string, dest: string): Promise<void> {
    this.check();
    const blob = this.blobs.get(fullPath);
    if (!blob) throw Object.assign(new Error(`no object ${fullPath}`), { code: 'storage/object-not-found' });
    this.downloads.push(fullPath);
    await this.onDownload?.(fullPath);
    await fsp.writeFile(dest, blob);
  }

  public async upload(localPath: string, fullPath: string): Promise<{ url: string }> {
    this.write('upload', fullPath);
    this.blobs.set(fullPath, await fsp.readFile(localPath));
    return { url: `https://storage.test/${fullPath}` };
  }

  public async readDocument(okey: string): Promise<DocumentModel | undefined | 'unreadable'> {
    this.check();
    const doc = this.docs.get(okey);
    if (!doc) return undefined;
    return doc.tenants.includes(this.tenantId) ? { ...doc } : 'unreadable';
  }

  public async createDocument(doc: DocumentModel): Promise<string> {
    this.write('createDocument', doc.okey, doc);
    this.docs.set(doc.okey, { ...doc });
    this.emitDocs();
    return doc.okey;
  }

  public async patchDocument(okey: string, patch: Partial<DocumentModel>): Promise<void> {
    this.write('patchDocument', okey, patch);
    const doc = this.docs.get(okey);
    if (!doc) throw new Error(`no document ${okey}`);
    this.docs.set(okey, { ...doc, ...patch });
    this.emitDocs();
  }

  public async createFolder(folder: FolderModel): Promise<string> {
    const okey = folder.okey || `folder-${this.nextFolderId++}`;
    this.write('createFolder', okey, folder);
    this.folders.set(okey, { ...folder, okey });
    this.emitFolders();
    return okey;
  }

  public async patchFolder(okey: string, patch: Partial<FolderModel>): Promise<void> {
    this.write('patchFolder', okey, patch);
    const folder = this.folders.get(okey);
    if (!folder) throw new Error(`no folder ${okey}`);
    this.folders.set(okey, { ...folder, ...patch });
    this.emitFolders();
  }

  public async groupAdminDelete(groupKey: string, okey: string, target: 'document' | 'folder'): Promise<void> {
    this.write('groupAdminDelete', okey, { groupKey, target });
    if (target === 'document') {
      const doc = this.docs.get(okey);
      if (doc) this.docs.set(okey, { ...doc, isArchived: true });
      this.emitDocs();
    } else {
      const folder = this.folders.get(okey);
      if (folder) this.folders.set(okey, { ...folder, isArchived: true });
      this.emitFolders();
    }
  }

  public async groupAdminRenameFolder(groupKey: string, okey: string, name: string): Promise<void> {
    this.write('groupAdminRenameFolder', okey, { groupKey, name });
    const folder = this.folders.get(okey);
    if (folder) this.folders.set(okey, { ...folder, name, title: folder.title ? name : folder.title });
    this.emitFolders();
  }

  public async readGroupAdmins(groupKey: string): Promise<string[]> {
    this.check();
    return [...(this.groupAdmins.get(groupKey) ?? [])];
  }

  public async readAlbumRoots(): Promise<string[]> {
    this.check();
    return [...this.albumRoots];
  }
}
