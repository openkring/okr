// apps/file-sync/src/remote/remote-adapter.ts
//
// The remote side of the sync (spec 1.190 §5.2–§5.8): what the engine reads from and writes to one
// tenant. `RemoteAdapter` is an interface so the engine can be tested with a fake; the Firebase
// implementation below talks to Firestore, Storage and the group-content callables as the signed-in
// person, so every read and write still goes through the rules.
//
// Refusals: every write rejects with `RemoteRefusedError` (code 'permission-denied') when the backend
// refuses it, never with the raw SDK error. Other failures (offline, quota, …) pass through unchanged
// so the engine can retry them.
//
// Outage: while the latest App Check mint failed, the enforced backend answers EVERYTHING with
// permission-denied. Such an answer says nothing about the rules, so it becomes
// `RemoteUnavailableError` — never «refused», never «unreadable» — and the engine must not decide
// anything about content from it.
import { readFile } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import {
  collection,
  doc,
  type DocumentData,
  getDoc,
  getDocsFromServer,
  onSnapshot,
  orderBy,
  query,
  type QueryConstraint,
  setDoc,
  updateDoc,
  where,
  type WhereFilterOp,
} from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { getDownloadURL, getStream, ref, uploadBytes } from 'firebase/storage';

import { END_FUTURE_DATE_STR } from '@okr/shared-constants';
import {
  type DbQuery,
  DocumentCollection,
  type DocumentModel,
  FolderCollection,
  type FolderModel,
  GroupCollection,
  type GroupModel,
  MembershipCollection,
  type MembershipModel,
  type Roles,
  UserCollection,
  WebsiteCollection,
  type WebsiteModel,
} from '@okr/shared-models';
import { getSystemQuery, getTodayStr, isValidAt } from '@okr/shared-util-core';
import { albumRootsOf } from '@okr/content-folder-util';

import { DE } from '../i18n/de';
import type { TenantSession } from './firebase';

export interface WhoAmI {
  uid: string;
  personKey: string;
  firstName: string;
  lastName: string;
  roles: Roles;
  /** The user's tenant (`users/{uid}.tenants[0]`); the caller compares it with the config entry. */
  tenantId: string;
}

export interface GroupRef {
  okey: string;
  name: string;
}

/** Called when a live query fails (e.g. the session expired). Default: written to stderr. */
export type WatchErrorFn = (error: Error) => void;

export interface RemoteAdapter {
  whoAmI(): Promise<WhoAmI>;
  /** Forgets the remembered `whoAmI()` (the engine calls it on disconnect, so a reconnect asks again). */
  reset(): void;
  /**
   * Not-archived folders of the tenant (`getSystemQuery`). Returns the unsubscribe function. The
   * watchers deliver only snapshots confirmed by the server, never one served from the local cache.
   */
  watchFolders(cb: (f: FolderModel[]) => void, onError?: WatchErrorFn): () => void;
  /** Not-archived documents of the tenant (`getSystemQuery`). */
  watchDocs(cb: (d: DocumentModel[]) => void, onError?: WatchErrorFn): () => void;
  /** The groups with a current membership of the person (`orgModelType: 'group'`). */
  watchMyGroups(cb: (g: GroupRef[]) => void, onError?: WatchErrorFn): () => void;
  /** The same groups, read once from the server (never from a cache): confirms a group was left. */
  readMyGroups(): Promise<GroupRef[]>;
  /** Writes the Storage object `fullPath` to the local file `dest` (overwriting it). */
  download(fullPath: string, dest: string): Promise<void>;
  upload(localPath: string, fullPath: string, mimeType: string): Promise<{ url: string }>;
  /** undefined = does not exist; 'unreadable' = exists but the rules refuse it (another tenant). */
  readDocument(okey: string): Promise<DocumentModel | undefined | 'unreadable'>;
  /** Writes under `doc.okey` (= the content hash, spec §5.5); never a random id. */
  createDocument(doc: DocumentModel): Promise<string>;
  patchDocument(okey: string, patch: Partial<DocumentModel>): Promise<void>;
  /** Writes under `f.okey` when set, else under a new random id. */
  createFolder(f: FolderModel): Promise<string>;
  patchFolder(okey: string, patch: Partial<FolderModel>): Promise<void>;
  /** `deleteGroupContent`: archive or detach a document/folder inside a group's tree, as its group admin. */
  groupAdminDelete(groupKey: string, okey: string, target: 'document' | 'folder'): Promise<void>;
  /** `updateGroupFolder`: rename a folder inside a group's tree, as its group admin. */
  groupAdminRenameFolder(groupKey: string, okey: string, name: string): Promise<void>;
  /** The person keys of the group's admins (`GroupModel.admins[].key`); [] when the group is gone. */
  readGroupAdmins(groupKey: string): Promise<string[]>;
  /**
   * The album roots of the tenant's websites (`websites/<id>.albumRootKey`): folders below one of them
   * must have a name that is a valid page address (isValidAlbumFolderName).
   */
  readAlbumRoots(): Promise<string[]>;
}

// ─── pure helpers (unit-tested) ─────────────────────────────────────────────────────────────

/** The backend refused a write. The message is the user-facing one, never the SDK's. */
export class RemoteRefusedError extends Error {
  public readonly code = 'permission-denied' as const;

  public constructor() {
    super(DE.remote.refused);
    this.name = 'RemoteRefusedError';
  }
}

/** The backend could not be asked (App Check mint failing): retry later, decide nothing. */
export class RemoteUnavailableError extends Error {
  public readonly code = 'unavailable' as const;

  public constructor(public readonly cause?: unknown) {
    super(DE.remote.unavailable);
    this.name = 'RemoteUnavailableError';
  }
}

/** Whether the session can currently trust a permission-denied (see TenantSession.appCheckHealthy). */
export type HealthFn = () => boolean;
const ALWAYS_HEALTHY: HealthFn = () => true;

/** Firestore, Storage and Functions spell "the rules said no" differently. */
const REFUSAL_CODES = new Set(['permission-denied', 'storage/unauthorized', 'functions/permission-denied']);

function errorCode(error: unknown): unknown {
  return (error as { code?: unknown } | undefined)?.code;
}

function isRefusal(error: unknown): boolean {
  return REFUSAL_CODES.has(String(errorCode(error)));
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

/** For reads: a refusal during an App Check outage becomes `RemoteUnavailableError`; else unchanged. */
export function toReadError(error: unknown, healthy: HealthFn = ALWAYS_HEALTHY): Error {
  if (isRefusal(error) && !healthy()) return new RemoteUnavailableError(error);
  return asError(error);
}

/**
 * Maps an SDK refusal to `RemoteRefusedError` (or `RemoteUnavailableError` during an App Check
 * outage); returns every other error unchanged.
 */
export function toRemoteError(error: unknown, healthy: HealthFn = ALWAYS_HEALTHY): Error {
  if (!isRefusal(error)) return asError(error);
  return healthy() ? new RemoteRefusedError() : new RemoteUnavailableError(error);
}

/** Runs a write; a refusal rejects with `RemoteRefusedError` (`RemoteUnavailableError` during an outage). */
export async function refusing<T>(write: () => Promise<T>, healthy: HealthFn = ALWAYS_HEALTHY): Promise<T> {
  try {
    return await write();
  } catch (error) {
    throw toRemoteError(error, healthy);
  }
}

/**
 * Runs a read by id; only a Firestore `permission-denied` becomes 'unreadable' — and only while App
 * Check is healthy (else `RemoteUnavailableError`). Anything else throws unchanged.
 */
export async function readOrUnreadable<T>(read: () => Promise<T>, healthy: HealthFn = ALWAYS_HEALTHY): Promise<T | 'unreadable'> {
  try {
    return await read();
  } catch (error) {
    if (errorCode(error) !== 'permission-denied') throw error;
    if (!healthy()) throw new RemoteUnavailableError(error);
    return 'unreadable';
  }
}

/** The groups of current group memberships, once each, in input order. */
export function currentGroups(memberships: readonly MembershipModel[], today: string): GroupRef[] {
  const seen = new Set<string>();
  const groups: GroupRef[] = [];
  for (const m of memberships) {
    if (m.orgModelType !== 'group' || !m.orgKey || seen.has(m.orgKey)) continue;
    // Legacy docs skip model defaults: a missing date is an open end.
    if (!isValidAt(m.dateOfEntry ?? '', m.dateOfExit || END_FUTURE_DATE_STR, today)) continue;
    seen.add(m.orgKey);
    groups.push({ okey: m.orgKey, name: m.orgName ?? '' });
  }
  return groups;
}

/**
 * The admins of a group as the callables check them (`admins[].key`, see assertCallerIsGroupAdmin),
 * plus the server-maintained mirror `adminKeys`. Empty keys are dropped.
 */
export function groupAdminKeys(group: Partial<Pick<GroupModel, 'admins' | 'adminKeys'>> | undefined): string[] {
  const keys = [...(group?.admins ?? []).map((a) => a?.key ?? ''), ...(group?.adminKeys ?? [])];
  return [...new Set(keys.filter((k) => k !== ''))];
}

/** The parts of a query snapshot `serverSnapshots` reads. */
export interface SnapshotLike {
  metadata: { fromCache: boolean };
  docs: { id: string; data(): DocumentData }[];
}

/**
 * A snapshot listener that passes on only snapshots the server confirmed. A cached one (offline,
 * or the first one after a reconnect) may be stale or partial, and the engine must never take
 * it for the remote truth; with `includeMetadataChanges` the confirmed one follows.
 */
export function serverSnapshots<T extends { okey: string }>(cb: (items: T[]) => void): (snap: SnapshotLike) => void {
  return (snap) => {
    if (snap.metadata.fromCache) return;
    cb(snap.docs.map((d) => fromSnapshot<T>(d.id, d.data())));
  };
}

/** A model read from Firestore: the document id re-attached as `okey`. */
export function fromSnapshot<T extends { okey: string }>(id: string, data: DocumentData): T {
  return { ...data, okey: id } as T;
}

/** The data to write: without `okey` (it is the document id) and without undefined fields. */
export function toWriteData(model: object): DocumentData {
  const data: DocumentData = {};
  for (const [key, value] of Object.entries(model)) {
    if (key !== 'okey' && value !== undefined) data[key] = value;
  }
  return data;
}

/**
 * The request of `updateGroupFolder` for a rename. The callable takes title, description, tags and
 * membersMayUpload from the request and blanks whatever is missing, so they are carried over from
 * the folder. The displayed name is `title || name` (1.189 browser): when the folder shows its
 * title, the title is renamed as well, or the rename would not be visible.
 */
export function groupFolderRenamePayload(tenantId: string, groupKey: string, folder: FolderModel, name: string) {
  const title = folder.title ?? '';
  return {
    tenantId,
    groupKey,
    okey: folder.okey,
    name,
    title: title.trim() === '' ? '' : name,
    description: folder.description ?? '',
    tags: folder.tags ?? '',
    membersMayUpload: folder.membersMayUpload === true,
  };
}

function toConstraints(dbQuery: readonly DbQuery[]): QueryConstraint[] {
  return dbQuery.map((q) => where(q.key, q.operator as WhereFilterOp, q.value));
}

function logWatchError(error: Error): void {
  console.error(`file-sync: ${error.message}`);
}

// ─── Firebase implementation ────────────────────────────────────────────────────────────────

export class FirebaseRemoteAdapter implements RemoteAdapter {
  private me?: Promise<WhoAmI>;

  private readonly healthy: HealthFn;

  public constructor(private readonly session: TenantSession) {
    this.healthy = () => session.appCheckHealthy();
  }

  public whoAmI(): Promise<WhoAmI> {
    this.me ??= this.loadMe().catch((error: unknown) => {
      this.me = undefined;
      throw error;
    });
    return this.me;
  }

  public reset(): void {
    this.me = undefined;
  }

  private async loadMe(): Promise<WhoAmI> {
    await this.session.auth.authStateReady();
    const user = this.session.auth.currentUser;
    if (!user) throw this.session.keychainError() ?? new Error(DE.remote.notSignedIn(this.session.tenantId));
    let snap;
    try {
      snap = await getDoc(doc(this.session.db, UserCollection, user.uid));
    } catch (error) {
      throw toReadError(error, this.healthy);
    }
    if (!snap.exists()) throw new Error(DE.remote.noUser(this.session.tenantId));
    const data = snap.data();
    return {
      uid: user.uid,
      personKey: data['personKey'] ?? '',
      firstName: data['firstName'] ?? '',
      lastName: data['lastName'] ?? '',
      roles: data['roles'] ?? {},
      tenantId: (data['tenants'] as string[] | undefined)?.[0] ?? '',
    };
  }

  public watchFolders(cb: (f: FolderModel[]) => void, onError: WatchErrorFn = logWatchError): () => void {
    return this.watch<FolderModel>(FolderCollection, toConstraints(getSystemQuery(this.session.tenantId)), cb, onError);
  }

  public watchDocs(cb: (d: DocumentModel[]) => void, onError: WatchErrorFn = logWatchError): () => void {
    return this.watch<DocumentModel>(DocumentCollection, toConstraints(getSystemQuery(this.session.tenantId)), cb, onError);
  }

  public watchMyGroups(cb: (g: GroupRef[]) => void, onError: WatchErrorFn = logWatchError): () => void {
    let unsubscribe: (() => void) | undefined;
    let stopped = false;
    this.whoAmI().then(
      (me) => {
        if (stopped) return;
        unsubscribe = this.watch<MembershipModel>(MembershipCollection, this.myGroupConstraints(me), (memberships) => cb(currentGroups(memberships, getTodayStr())), onError);
      },
      (error: unknown) => onError(asError(error)),
    );
    return () => {
      stopped = true;
      unsubscribe?.();
    };
  }

  public async readMyGroups(): Promise<GroupRef[]> {
    const me = await this.whoAmI();
    try {
      const snap = await getDocsFromServer(query(collection(this.session.db, MembershipCollection), ...this.myGroupConstraints(me)));
      return currentGroups(snap.docs.map((d) => fromSnapshot<MembershipModel>(d.id, d.data())), getTodayStr());
    } catch (error) {
      throw toReadError(error, this.healthy);
    }
  }

  /**
   * Same clauses and order as MembershipService.listMembershipsOfMember, so the existing composite
   * index (tenants + isArchived + memberKey + memberModelType + orgModelType + orgKey) serves it.
   */
  private myGroupConstraints(me: WhoAmI): QueryConstraint[] {
    return [
      where('memberKey', '==', me.personKey),
      where('memberModelType', '==', 'person'),
      where('orgModelType', '==', 'group'),
      ...toConstraints(getSystemQuery(this.session.tenantId)),
      orderBy('orgKey', 'asc'),
    ];
  }

  private watch<T extends { okey: string }>(name: string, constraints: QueryConstraint[], cb: (items: T[]) => void, onError: WatchErrorFn): () => void {
    return onSnapshot(
      query(collection(this.session.db, name), ...constraints),
      { includeMetadataChanges: true },
      serverSnapshots<T>(cb),
      (error) => onError(toReadError(error, this.healthy)),
    );
  }

  public async download(fullPath: string, dest: string): Promise<void> {
    try {
      const stream = getStream(ref(this.session.storage, fullPath)) as unknown as NodeJS.ReadableStream;
      await pipeline(stream instanceof Readable ? stream : Readable.from(stream), createWriteStream(dest));
    } catch (error) {
      throw toReadError(error, this.healthy);
    }
  }

  public upload(localPath: string, fullPath: string, mimeType: string): Promise<{ url: string }> {
    return refusing(async () => {
      const objectRef = ref(this.session.storage, fullPath);
      await uploadBytes(objectRef, await readFile(localPath), { contentType: mimeType });
      return { url: await getDownloadURL(objectRef) };
    }, this.healthy);
  }

  public readDocument(okey: string): Promise<DocumentModel | undefined | 'unreadable'> {
    return readOrUnreadable(async () => {
      const snap = await getDoc(doc(this.session.db, DocumentCollection, okey));
      return snap.exists() ? fromSnapshot<DocumentModel>(snap.id, snap.data()) : undefined;
    }, this.healthy);
  }

  public async createDocument(model: DocumentModel): Promise<string> {
    if (!model.okey) throw new Error(DE.remote.missingDocumentKey);
    await refusing(() => setDoc(doc(this.session.db, DocumentCollection, model.okey), toWriteData(model)), this.healthy);
    return model.okey;
  }

  public patchDocument(okey: string, patch: Partial<DocumentModel>): Promise<void> {
    return refusing(() => updateDoc(doc(this.session.db, DocumentCollection, okey), toWriteData(patch)), this.healthy);
  }

  public async createFolder(folder: FolderModel): Promise<string> {
    const folders = collection(this.session.db, FolderCollection);
    const target = folder.okey ? doc(folders, folder.okey) : doc(folders);
    await refusing(() => setDoc(target, toWriteData(folder)), this.healthy);
    return target.id;
  }

  public patchFolder(okey: string, patch: Partial<FolderModel>): Promise<void> {
    return refusing(() => updateDoc(doc(this.session.db, FolderCollection, okey), toWriteData(patch)), this.healthy);
  }

  public groupAdminDelete(groupKey: string, okey: string, target: 'document' | 'folder'): Promise<void> {
    return refusing(async () => {
      await httpsCallable(this.session.functions, 'deleteGroupContent')({ tenantId: this.session.tenantId, groupKey, target, okey });
    }, this.healthy);
  }

  public async readGroupAdmins(groupKey: string): Promise<string[]> {
    let snap;
    try {
      snap = await getDoc(doc(this.session.db, GroupCollection, groupKey));
    } catch (error) {
      throw toReadError(error, this.healthy);
    }
    return snap.exists() ? groupAdminKeys(snap.data() as Partial<GroupModel>) : [];
  }

  public async readAlbumRoots(): Promise<string[]> {
    let snap;
    try {
      snap = await getDocsFromServer(query(collection(this.session.db, WebsiteCollection), ...toConstraints(getSystemQuery(this.session.tenantId))));
    } catch (error) {
      throw toReadError(error, this.healthy);
    }
    return albumRootsOf(snap.docs.map((d) => d.data() as Partial<WebsiteModel>));
  }

  public async groupAdminRenameFolder(groupKey: string, okey: string, name: string): Promise<void> {
    const snap = await refusing(() => getDoc(doc(this.session.db, FolderCollection, okey)), this.healthy);
    if (!snap.exists()) throw new Error(DE.remote.folderNotFound(okey));
    const folder = fromSnapshot<FolderModel>(snap.id, snap.data());
    await refusing(async () => {
      await httpsCallable(this.session.functions, 'updateGroupFolder')(groupFolderRenamePayload(this.session.tenantId, groupKey, folder, name));
    }, this.healthy);
  }
}
