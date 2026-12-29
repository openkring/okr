import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, promises as fsp, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DocumentModel, FolderModel } from '@okr/shared-models';

import { DE } from '../i18n/de';
import { createLocalAdapter, type LocalAdapter } from '../local/local-adapter';
import { osascriptArgs } from '../local/macos';
import { RemoteUnavailableError, type WhoAmI } from '../remote/remote-adapter';
import { FakeRemoteAdapter } from '../testing/fake-remote-adapter';
import { StateStore, STATE_FILE } from './state-store';
import { TenantSync } from './tenant-sync';

const TENANT = 'scs';
const ANNA: WhoAmI = { uid: 'u-anna', personKey: 'p-anna', firstName: 'Anna', lastName: 'Muster', roles: { registered: true }, tenantId: TENANT };

const sha = (content: string) => createHash('sha256').update(content).digest('hex');

let base: string;
let root: string;
let trashDir: string;
let notes: string[][];
let trashed: string[];
let remote: FakeRemoteAdapter;
let local: LocalAdapter;
let syncs: TenantSync[];
/** Added to Date.now() for the engine: `settle()` lets the person's last change age past STABLE_MS. */
let clock: number;
/** The engine's watcher callback (driven by hand, so a test decides which paths were touched). */
let touch: (relPath: string) => void;
/** Runs right after each scan (e.g. a file reappears between scan and apply). */
let afterScan: (() => void) | undefined;

/** The person's change is older than the stable time (5 s) when the engine looks next. */
const settle = () => {
  clock += 10_000;
};

function folder(okey: string, name: string, parents: string[], membersMayUpload = true, ownerKey = 'p-other'): FolderModel {
  return Object.assign(new FolderModel(TENANT), { okey, name, title: '', parents, membersMayUpload, ownerKey });
}

function doc(content: string, title: string, folderKeys: string[], extra: Partial<DocumentModel> = {}): DocumentModel {
  const okey = sha(content);
  return Object.assign(new DocumentModel(TENANT), {
    okey, hash: okey, title, fullPath: `tenant/${TENANT}/document/${okey}/${title}.txt`, folderKeys,
    size: content.length, authorKey: 'p-other', dateOfDocCreation: '20261101', ...extra,
  });
}

/** 20 unrelated files in Protokolle, so a single delete or revert stays below the safety brake. */
function fillers(folderKey = 'f-prot'): void {
  for (let i = 0; i < 20; i++) remote.putDoc(doc(`x${i}`, `X${i}`, [folderKey]), `x${i}`);
}

/** Writes a local file with an mtime far enough in the past to count as finished. */
function write(rel: string, content: string): void {
  const abs = path.join(root, rel);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, content);
  const old = new Date(Date.now() - 60_000);
  utimesSync(abs, old, old);
}

const read = (rel: string) => readFileSync(path.join(root, rel), 'utf8');
const has = (rel: string) => existsSync(path.join(root, rel));

function newSync(): TenantSync {
  const sync = new TenantSync({ tenantId: TENANT, remote, local, now: () => Date.now() + clock });
  syncs.push(sync);
  return sync;
}

async function started(): Promise<TenantSync> {
  const sync = newSync();
  await sync.start();
  await sync.reconcileNow();
  return sync;
}

beforeEach(() => {
  base = mkdtempSync(path.join(tmpdir(), 'file-sync-engine-'));
  root = path.join(base, TENANT);
  trashDir = path.join(base, 'Trash');
  mkdirSync(root);
  mkdirSync(trashDir);
  notes = [];
  trashed = [];
  syncs = [];
  clock = 0;
  touch = () => undefined;
  afterScan = undefined;
  const real = createLocalAdapter({
    tenantRoot: root,
    osascript: async (args) => {
      if (args.includes(osascriptArgs.trash('x')[3])) {
        const abs = args[args.length - 1];
        trashed.push(path.relative(root, abs));
        renameSync(abs, path.join(trashDir, `${trashed.length}-${path.basename(abs)}`));
      } else {
        notes.push(args.slice(-2));
      }
    },
  });
  local = {
    ...real,
    async scan(cache) {
      const files = await real.scan(cache);
      afterScan?.();
      return files;
    },
    watch(onChange) {
      touch = onChange;
      return () => undefined;
    },
  };
  remote = new FakeRemoteAdapter(ANNA, TENANT);
  remote.groups = [{ okey: 'g1', name: 'Vorstand' }];
  remote.putFolder(folder('g1', 'Vorstand', ['scs-groups']));
  remote.putFolder(folder('f-prot', 'Protokolle', ['g1']));
  remote.putFolder(folder('f-closed', 'Archiv', ['g1'], false));
});

afterEach(async () => {
  for (const s of syncs) await s.stop();
  rmSync(base, { recursive: true, force: true });
});

describe('first run', () => {
  it('downloads everything, smallest first, and writes nothing remotely', async () => {
    const big = doc('b'.repeat(300), 'Gross', ['g1']);
    const small = doc('s', 'Klein', ['f-prot']);
    const mid = doc('m'.repeat(40), 'Mittel', ['g1']);
    for (const [d, c] of [[big, 'b'.repeat(300)], [small, 's'], [mid, 'm'.repeat(40)]] as const) remote.putDoc(d, c);
    await started();
    expect(remote.downloads).toEqual([small.fullPath, mid.fullPath, big.fullPath]);
    expect(read('Vorstand/Gross.txt')).toBe('b'.repeat(300));
    expect(read('Vorstand/Protokolle/Klein.txt')).toBe('s');
    expect(remote.writes).toEqual([]);
    expect(readdirNoState()).toEqual(['Vorstand']);
  });

  // first real run (scs, 2026-12-02): older documents store Storage's MD5 (base64) as `hash`, not a SHA-256
  it('a legacy document whose hash is an MD5 (base64) is downloaded when the MD5 matches', async () => {
    const legacy = doc('l'.repeat(50), 'Alt', ['g1'], { hash: createHash('md5').update('l'.repeat(50)).digest('base64') });
    remote.putDoc(legacy, 'l'.repeat(50));
    await started();
    expect(read('Vorstand/Alt.txt')).toBe('l'.repeat(50));
  });

  it('a legacy MD5 that does not match the file is still refused', async () => {
    const legacy = doc('w'.repeat(50), 'Falsch', ['g1'], { hash: createHash('md5').update('other').digest('base64') });
    remote.putDoc(legacy, 'w'.repeat(50));
    await started();
    expect(existsSync(path.join(root, 'Vorstand/Falsch.txt'))).toBe(false);
    expect(notes.some((n) => n[1] === DE.sync.downloadFailed('Vorstand/Falsch.txt'))).toBe(true);
  });

  // first real run (scs, 2026-12-02): one document whose file Storage refuses stopped every round
  it('a file Storage refuses is skipped with a notice; the other downloads go on', async () => {
    const big = doc('b'.repeat(300), 'Gross', ['g1']);
    const small = doc('s', 'Klein', ['f-prot']);
    const mid = doc('m'.repeat(40), 'Mittel', ['g1']);
    for (const [d, c] of [[big, 'b'.repeat(300)], [small, 's'], [mid, 'm'.repeat(40)]] as const) remote.putDoc(d, c);
    remote.onDownload = (fullPath) => {
      if (fullPath === mid.fullPath) throw Object.assign(new Error('User does not have permission'), { code: 'storage/unauthorized' });
    };
    await started();
    expect(read('Vorstand/Protokolle/Klein.txt')).toBe('s');
    expect(read('Vorstand/Gross.txt')).toBe('b'.repeat(300));
    expect(existsSync(path.join(root, 'Vorstand/Mittel.txt'))).toBe(false);
    expect(notes.some((n) => n[1] === DE.sync.downloadRefused('Vorstand/Mittel.txt'))).toBe(true);
    expect(remote.writes).toEqual([]);
  });

  it('pauses with a notification when the files would not fit on the disk', async () => {
    remote.putDoc(doc('x', 'Datei', ['g1']), 'x');
    const tight: LocalAdapter = { ...local, freeBytes: async () => 0 };
    const sync = new TenantSync({ tenantId: TENANT, remote, local: tight });
    syncs.push(sync);
    await sync.start();
    await sync.reconcileNow();
    expect(remote.downloads).toEqual([]);
    expect(sync.status().paused).toBe('disk-full');
    expect(notes).toHaveLength(1);
  });
});

function readdirNoState(): string[] {
  return readdirSync(root).filter((n) => n !== '.file-sync').sort();
}

describe('edits and copies', () => {
  it('an edit becomes one new document keyed by its hash with priorVersionKey', async () => {
    const budget = doc('v1', 'Budget', ['g1']);
    remote.putDoc(budget, 'v1');
    const sync = await started();
    write('Vorstand/Budget.txt', 'v2');
    await sync.reconcileNow();
    const creates = remote.writes.filter((w) => w.op === 'createDocument');
    expect(creates).toHaveLength(1);
    expect(creates[0].key).toBe(sha('v2'));
    expect(creates[0].data).toMatchObject({ okey: sha('v2'), hash: sha('v2'), priorVersionKey: budget.okey, folderKeys: ['g1'], authorKey: 'p-anna' });
    expect(remote.writeOps()).toEqual([`upload:tenant/${TENANT}/document/${sha('v2')}/Budget.txt`, `createDocument:${sha('v2')}`]);
    await sync.reconcileNow();
    expect(remote.writes).toHaveLength(2);
  });

  it('the same file copied into a second folder adds that folder: no upload, no new document', async () => {
    const budget = doc('v1', 'Budget', ['g1']);
    remote.putDoc(budget, 'v1');
    const sync = await started();
    write('Vorstand/Protokolle/Budget.txt', 'v1');
    await sync.reconcileNow();
    expect(remote.writeOps()).toEqual([`patchDocument:${budget.okey}`]);
    expect(remote.writes[0].data).toMatchObject({ folderKeys: ['g1', 'f-prot'] });
    await sync.reconcileNow();
    expect(remote.writes).toHaveLength(1);
  });
});

describe('revert to an older version', () => {
  function chain(): DocumentModel[] {
    const v1 = doc('v1', 'Budget', ['g1'], { authorKey: 'p-anna' });
    const v2 = doc('v2', 'Budget', ['g1'], { priorVersionKey: v1.okey });
    const v3 = doc('v3', 'Budget', ['g1'], { priorVersionKey: v2.okey });
    remote.putDoc(v1, 'v1');
    remote.putDoc(v2, 'v2');
    remote.putDoc(v3, 'v3');
    fillers();
    return [v1, v2, v3];
  }

  it('archives v3 then v2, and the next reconcile makes no writes', async () => {
    const [, v2, v3] = chain();
    const sync = await started();
    expect(read('Vorstand/Budget.txt')).toBe('v3');
    write('Vorstand/Budget.txt', 'v1');
    await sync.reconcileNow();
    expect(remote.writeOps()).toEqual([`patchDocument:${v3.okey}`, `patchDocument:${v2.okey}`]);
    expect(remote.writes.map((w) => w.data)).toEqual([{ isArchived: true }, { isArchived: true }]);
    await sync.reconcileNow();
    expect(remote.writes).toHaveLength(2);
    expect(read('Vorstand/Budget.txt')).toBe('v1');
  });

  it('pre-checks every archive and starts none when one fails: (nicht hochgeladen), zero writes', async () => {
    const [, v2] = chain();
    remote.putDoc({ ...v2, folderKeys: ['g1', 'f-closed'] });
    const sync = await started();
    write('Vorstand/Budget.txt', 'v1');
    await sync.reconcileNow();
    expect(remote.writes).toEqual([]);
    expect(read('Vorstand/Budget (nicht hochgeladen).txt')).toBe('v1');
    expect(read('Vorstand/Budget.txt')).toBe('v3');
    await sync.reconcileNow();
    expect(remote.writes).toEqual([]);
  });

  it('a refusal mid-way stops, reports, and leaves the head as the next reconcile finds it', async () => {
    const [, v2, v3] = chain();
    remote.refuse = (op, key) => op === 'patchDocument' && key === v2.okey;
    const sync = await started();
    write('Vorstand/Budget.txt', 'v1');
    await sync.reconcileNow();
    expect(remote.writeOps()).toEqual([`patchDocument:${v3.okey}`]);
    expect(notes.length).toBeGreaterThan(0);
    expect(read('Vorstand/Budget (nicht hochgeladen).txt')).toBe('v1');
    expect(read('Vorstand/Budget.txt')).toBe('v2');
    await sync.reconcileNow();
    expect(remote.writes).toHaveLength(1);
    expect(read('Vorstand/Budget.txt')).toBe('v2');
  });
});

describe('refusals (Review-Focus 5)', () => {
  it('a refused upload leaves a (nicht hochgeladen) copy, restores the original and is not retried', async () => {
    const budget = doc('v1', 'Budget', ['g1']);
    remote.putDoc(budget, 'v1');
    remote.refuse = (op) => op === 'createDocument';
    const sync = await started();
    write('Vorstand/Budget.txt', 'mine');
    await sync.reconcileNow();
    expect(read('Vorstand/Budget (nicht hochgeladen).txt')).toBe('mine');
    expect(read('Vorstand/Budget.txt')).toBe('v1');
    expect(notes).toHaveLength(1);
    const writes = remote.writes.length;
    await sync.reconcileNow();
    await sync.reconcileNow();
    expect(remote.writes).toHaveLength(writes);
    expect(notes).toHaveLength(1);
  });
});

describe('same content as another file in the folder (M3)', () => {
  it('a synced file overwritten with a neighbour\'s content plans no removal, never brakes, and takes remote edits', async () => {
    const budget = doc('v1', 'Budget', ['g1']);
    const other = doc('o', 'Andere', ['g1']);
    remote.putDoc(budget, 'v1');
    remote.putDoc(other, 'o');
    const sync = await started();
    write('Vorstand/Budget.txt', 'o');
    for (let i = 0; i < 3; i++) await sync.reconcileNow();
    expect(sync.status().paused).toBeUndefined();
    expect(remote.writes).toEqual([]);
    expect(read('Vorstand/Andere.txt')).toBe('o');
    const edited = doc('v2', 'Budget', ['g1'], { priorVersionKey: budget.okey });
    remote.putDoc(edited, 'v2');
    remote.putDoc({ ...budget, isArchived: true }, 'v1');
    await sync.reconcileNow();
    expect(sync.status().paused).toBeUndefined();
    expect(read('Vorstand/Budget.txt')).toBe('v2');
  });

  it('a synced file whose document was archived elsewhere, then given a neighbour\'s content, never brakes once the document is restored', async () => {
    const budget = doc('v1', 'Budget', ['g1']);
    const other = doc('o', 'Andere', ['g1']);
    remote.putDoc(budget, 'v1');
    remote.putDoc(other, 'o');
    const sync = await started();
    remote.putDoc({ ...budget, isArchived: true }, 'v1');
    write('Vorstand/Budget.txt', 'o');
    await sync.reconcileNow();
    remote.putDoc({ ...budget, isArchived: false }, 'v1');
    for (let i = 0; i < 3; i++) await sync.reconcileNow();
    expect(sync.status().paused).toBeUndefined();
    expect(remote.writes).toEqual([]);
    expect(read('Vorstand/Budget.txt')).toBe('v1');
  });

  it('an admin\'s synced top-level file overwritten with another top-level file\'s content plans no removal', async () => {
    remote.me = { ...ANNA, roles: { registered: true, admin: true, privileged: true, contentAdmin: true } };
    const a = doc('a1', 'A', []);
    const b = doc('b1', 'B', []);
    remote.putDoc(a, 'a1');
    remote.putDoc(b, 'b1');
    const sync = await started();
    expect(read('A.txt')).toBe('a1');
    write('A.txt', 'b1');
    for (let i = 0; i < 3; i++) await sync.reconcileNow();
    expect(sync.status().paused).toBeUndefined();
    expect(remote.writeOps().filter((w) => w.startsWith('archive') || w.includes('folderKeys'))).toEqual([]);
    expect(remote.writes.filter((w) => (w.data as { isArchived?: boolean } | undefined)?.isArchived === true)).toEqual([]);
  });
});

describe('safety', () => {
  it('Review-Focus 1: a deleted root pauses root-missing with zero remote writes', async () => {
    remote.putDoc(doc('a', 'A', ['g1']), 'a');
    remote.putDoc(doc('b', 'B', ['g1']), 'b');
    const sync = await started();
    rmSync(root, { recursive: true, force: true });
    await sync.reconcileNow();
    expect(sync.status().paused).toBe('root-missing');
    expect(remote.writes).toEqual([]);
    expect(trashed).toEqual([]);
  });

  it('state survives a restart: a new TenantSync makes no writes when nothing changed', async () => {
    remote.putDoc(doc('a', 'A', ['g1']), 'a');
    remote.putDoc(doc('b', 'B', ['f-prot']), 'b');
    const first = await started();
    await first.stop();
    const downloads = remote.downloads.length;
    await started();
    expect(remote.writes).toEqual([]);
    expect(remote.downloads).toHaveLength(downloads);
    expect(trashed).toEqual([]);
  });

  it('a corrupt state file pauses with a notification and is never read as «no base»', async () => {
    remote.putDoc(doc('a', 'A', ['g1']), 'a');
    write('Vorstand/Eigenes.txt', 'mine');
    mkdirSync(path.join(root, '.file-sync'));
    writeFileSync(path.join(root, '.file-sync', 'state.json'), '{"version":1,"base":[');
    const sync = await started();
    expect(sync.status().paused).toBe('state-corrupt');
    expect(remote.writes).toEqual([]);
    expect(remote.downloads).toEqual([]);
    expect(notes).toHaveLength(1);
    expect(readFileSync(path.join(root, '.file-sync', 'state.json'), 'utf8')).toBe('{"version":1,"base":[');
  });

  it('an App Check outage changes nothing on either side', async () => {
    remote.putDoc(doc('a', 'A', ['g1']), 'a');
    remote.putDoc(doc('b', 'B', ['g1']), 'b');
    fillers();
    const sync = await started();
    write('Vorstand/A.txt', 'a2');
    rmSync(path.join(root, 'Vorstand/B.txt'));
    remote.unavailable = true;
    await sync.reconcileNow();
    expect(remote.writes).toEqual([]);
    expect(read('Vorstand/A.txt')).toBe('a2');
    expect(has('Vorstand/A (nicht hochgeladen).txt')).toBe(false);
    expect(trashed).toEqual([]);
    remote.unavailable = false;
    settle();
    await sync.reconcileNow();
    expect(remote.writeOps()).toContain(`createDocument:${sha('a2')}`);
    expect(remote.writeOps()).toContain(`patchDocument:${sha('b')}`);
  });

  it('an unreadable folder is present-but-unknown, never deleted', async () => {
    remote.putDoc(doc('a', 'A', ['f-prot']), 'a');
    fillers('g1');
    const sync = await started();
    chmodSync(path.join(root, 'Vorstand/Protokolle'), 0o000);
    try {
      await sync.reconcileNow();
    } finally {
      chmodSync(path.join(root, 'Vorstand/Protokolle'), 0o755);
    }
    expect(remote.writes).toEqual([]);
    expect(trashed).toEqual([]);
  });

  it('a file still being written is not uploaded until it has been left alone', async () => {
    remote.putDoc(doc('v1', 'Budget', ['g1']), 'v1');
    const sync = await started();
    writeFileSync(path.join(root, 'Vorstand/Budget.txt'), 'v2');
    await sync.reconcileNow();
    expect(remote.writes).toEqual([]);
    expect(read('Vorstand/Budget.txt')).toBe('v2');
    const old = new Date(Date.now() - 60_000);
    utimesSync(path.join(root, 'Vorstand/Budget.txt'), old, old);
    await sync.reconcileNow();
    expect(remote.writeOps()).toContain(`createDocument:${sha('v2')}`);
  });

  it('the safety brake holds back a mass delete and stays paused', async () => {
    fillers('g1');
    const sync = await started();
    for (let i = 0; i < 20; i++) rmSync(path.join(root, `Vorstand/X${i}.txt`));
    await sync.reconcileNow();
    expect(sync.status().paused).toBe('brake');
    expect(remote.writes).toEqual([]);
    expect(notes).toHaveLength(1);
    await sync.reconcileNow();
    expect(remote.writes).toEqual([]);
    expect(notes).toHaveLength(1);
  });

  it('a member deleting a whole group folder archives nothing and gets it back', async () => {
    remote.putDoc(doc('a', 'A', ['g1']), 'a');
    const sync = await started();
    rmSync(path.join(root, 'Vorstand'), { recursive: true });
    await sync.reconcileNow();
    expect(remote.writes).toEqual([]);
    expect(read('Vorstand/A.txt')).toBe('a');
  });
});

describe('after a repair', () => {
  it('the first run only adds: an empty base trashes and archives nothing', async () => {
    remote.putDoc(doc('a', 'Alt', ['g1']), 'a');
    const sync = await started();
    // base is gone (repair), the file on the Mac is gone too: with an empty base this must NOT archive anything
    await sync.stop();
    rmSync(path.join(root, 'Vorstand/Alt.txt'));
    writeFileSync(path.join(root, '.file-sync', STATE_FILE), JSON.stringify({ version: 1, base: [], names: [], refused: [], readOnly: [], firstRunAfterRepair: true }));
    remote.putDoc(doc('b', 'Neu', ['g1']), 'b');
    const again = await started();
    expect(read('Vorstand/Alt.txt')).toBe('a');
    expect(read('Vorstand/Neu.txt')).toBe('b');
    expect(remote.writes).toEqual([]);
    expect(trashed).toEqual([]);
    const state = JSON.parse(readFileSync(path.join(root, '.file-sync', STATE_FILE), 'utf8'));
    expect(state.firstRunAfterRepair).toBeUndefined();
    expect(state.base.length).toBeGreaterThan(0);
    expect(again.status().paused).toBeUndefined();
  });

  it('reloadState picks up a state file written behind the engine back', async () => {
    const sync = await started();
    writeFileSync(path.join(root, '.file-sync', STATE_FILE), '{not json');
    await sync.reloadState();
    expect(sync.status().paused).toBe('state-corrupt');
    writeFileSync(path.join(root, '.file-sync', STATE_FILE), JSON.stringify({ version: 1, base: [], names: [], firstRunAfterRepair: true }));
    await sync.reloadState();
    expect(sync.status().paused).toBeUndefined();
  });

  it('reports conflicts, rejected and refused paths in its status', async () => {
    remote.putDoc(doc('a', 'Alt', ['g1']), 'a');
    const sync = await started();
    expect(sync.status().conflicts).toEqual([]);
    expect(sync.status().refused).toEqual([]);
  });

  it('logs one line per action', async () => {
    const lines: string[] = [];
    remote.putDoc(doc('a', 'Alt', ['g1']), 'a');
    const sync = new TenantSync({ tenantId: TENANT, remote, local, log: (l) => lines.push(l) });
    syncs.push(sync);
    await sync.start();
    expect(lines).toContain('download Vorstand/Alt.txt');
  });
});

describe('deletes', () => {
  it('a deleted file is archived; a file archived in the app goes to the Trash', async () => {
    const a = doc('a', 'A', ['g1']);
    const b = doc('b', 'B', ['g1']);
    remote.putDoc(a, 'a');
    remote.putDoc(b, 'b');
    fillers();
    const sync = await started();
    rmSync(path.join(root, 'Vorstand/A.txt'));
    settle();
    await sync.reconcileNow();
    expect(remote.writes).toEqual([{ op: 'patchDocument', key: a.okey, data: { isArchived: true } }]);
    remote.putDoc({ ...b, isArchived: true });
    await sync.reconcileNow();
    expect(trashed).toEqual(['Vorstand/B.txt']);
    expect(remote.writes).toHaveLength(1);
  });

  it('a group admin deletes what the rules refuse through deleteGroupContent', async () => {
    const closed = doc('c', 'Alt', ['f-closed']);
    remote.putDoc(closed, 'c');
    fillers();
    remote.groupAdmins.set('g1', ['p-anna']);
    const sync = await started();
    rmSync(path.join(root, 'Vorstand/Archiv/Alt.txt'));
    settle();
    await sync.reconcileNow();
    expect(remote.writes).toEqual([{ op: 'groupAdminDelete', key: closed.okey, data: { groupKey: 'g1', target: 'document' } }]);
  });

  it('a delete the person may not make is rolled back: the file comes back', async () => {
    remote.putDoc(doc('c', 'Alt', ['f-closed']), 'c');
    fillers();
    const sync = await started();
    rmSync(path.join(root, 'Vorstand/Archiv/Alt.txt'), { force: true });
    settle();
    await sync.reconcileNow();
    expect(remote.writes).toEqual([]);
    expect(read('Vorstand/Archiv/Alt.txt')).toBe('c');
    expect(notes).toHaveLength(1);
  });
});

describe('deleting a versioned file', () => {
  it('archives the whole chain head first, and nothing comes back', async () => {
    const v1 = doc('v1', 'Budget', ['g1']);
    const v2 = doc('v2', 'Budget', ['g1'], { priorVersionKey: v1.okey });
    const v3 = doc('v3', 'Budget', ['g1'], { priorVersionKey: v2.okey });
    for (const [d, c] of [[v1, 'v1'], [v2, 'v2'], [v3, 'v3']] as const) remote.putDoc(d, c);
    fillers();
    const sync = await started();
    const downloads = remote.downloads.length;
    rmSync(path.join(root, 'Vorstand/Budget.txt'));
    settle();
    await sync.reconcileNow();
    expect(remote.writeOps()).toEqual([`patchDocument:${v3.okey}`, `patchDocument:${v2.okey}`, `patchDocument:${v1.okey}`]);
    expect(remote.writes.map((w) => w.data)).toEqual([{ isArchived: true }, { isArchived: true }, { isArchived: true }]);
    await sync.reconcileNow();
    expect(remote.writes).toHaveLength(3);
    expect(remote.downloads).toHaveLength(downloads);
    expect(has('Vorstand/Budget.txt')).toBe(false);
  });

  it('archives none when one version may not be archived, and the file comes back', async () => {
    // a system document can never be archived from a tenant (getDeletePatch is empty)
    const v1 = doc('v1', 'Budget', ['g1'], { tenants: [TENANT, 'system'] });
    const v2 = doc('v2', 'Budget', ['g1'], { priorVersionKey: v1.okey });
    remote.putDoc(v1, 'v1');
    remote.putDoc(v2, 'v2');
    fillers();
    const sync = await started();
    rmSync(path.join(root, 'Vorstand/Budget.txt'));
    settle();
    await sync.reconcileNow();
    expect(remote.writes).toEqual([]);
    expect(read('Vorstand/Budget.txt')).toBe('v2');
  });
});

describe('fix round 1', () => {
  it('a save during a download wins: the edit survives and the base stays', async () => {
    const v1 = doc('v1', 'Budget', ['g1']);
    remote.putDoc(v1, 'v1');
    const sync = await started();
    remote.putDoc(doc('v2', 'Budget', ['g1'], { priorVersionKey: v1.okey }), 'v2');
    remote.onDownload = () => writeFileSync(path.join(root, 'Vorstand/Budget.txt'), 'mine');
    await sync.reconcileNow();
    remote.onDownload = undefined;
    expect(read('Vorstand/Budget.txt')).toBe('mine');
    const state = await new StateStore(local).load();
    expect(state?.base.find((b) => b.relPath === 'Vorstand/Budget.txt')).toMatchObject({ okey: v1.okey, localHash: sha('v1') });
  });

  it('remote items below an unreadable folder are left alone and the run completes', async () => {
    remote.putDoc(doc('a', 'A', ['f-prot']), 'a');
    const sync = await started();
    const downloads = remote.downloads.length;
    chmodSync(path.join(root, 'Vorstand/Protokolle'), 0o000);
    remote.putDoc(doc('n', 'Neu', ['f-prot']), 'n');
    try {
      await sync.reconcileNow();
    } finally {
      chmodSync(path.join(root, 'Vorstand/Protokolle'), 0o755);
    }
    expect(remote.downloads).toHaveLength(downloads);
    expect(remote.writes).toEqual([]);
    expect(sync.status().error).toBeUndefined();
  });

  it('never downloads through a symlink inside the root', async () => {
    remote.putDoc(doc('a', 'A', ['f-prot']), 'a');
    fillers('g1');
    const sync = await started();
    const downloads = remote.downloads.length;
    rmSync(path.join(root, 'Vorstand/Protokolle'), { recursive: true });
    symlinkSync(path.join(root, 'Vorstand/Archiv'), path.join(root, 'Vorstand/Protokolle'));
    remote.putDoc(doc('n', 'Neu', ['f-prot']), 'n');
    await sync.reconcileNow();
    expect(remote.downloads).toHaveLength(downloads);
    expect(has('Vorstand/Archiv/Neu.txt')).toBe(false);
    expect(remote.writes).toEqual([]);
    expect(sync.status().error).toBeUndefined();
  });

  it('a symlink out of the root does not stall the run', async () => {
    remote.putDoc(doc('a', 'A', ['f-prot']), 'a');
    fillers('g1');
    const sync = await started();
    const outside = path.join(base, 'outside');
    mkdirSync(outside);
    rmSync(path.join(root, 'Vorstand/Protokolle'), { recursive: true });
    symlinkSync(outside, path.join(root, 'Vorstand/Protokolle'));
    remote.putDoc(doc('n', 'Neu', ['f-prot']), 'n');
    await sync.reconcileNow();
    expect(readdirSync(outside)).toEqual([]);
    expect(remote.writes).toEqual([]);
    expect(sync.status().error).toBeUndefined();
  });

  it('a folder deleted in the app stays when it holds something the scan could not read', async () => {
    remote.putDoc(doc('a', 'A', ['f-prot']), 'a');
    fillers('g1');
    const sync = await started();
    const privat = path.join(root, 'Vorstand/Protokolle/privat');
    mkdirSync(privat);
    chmodSync(privat, 0o000);
    remote.putFolder({ ...(remote.folders.get('f-prot') as FolderModel), isArchived: true });
    try {
      await sync.reconcileNow();
    } finally {
      chmodSync(privat, 0o755);
    }
    expect(trashed).toEqual([]);
    expect(read('Vorstand/Protokolle/A.txt')).toBe('a');
    expect(notes).toHaveLength(1);
  });

  it('a delete never follows the chain into another group', async () => {
    remote.putFolder(folder('g2', 'Kasse', ['scs-groups']));
    const v1 = doc('v1', 'Budget', ['g2']);
    const v2 = doc('v2', 'Budget', ['g1'], { priorVersionKey: v1.okey });
    const v3 = doc('v3', 'Budget', ['g1'], { priorVersionKey: v2.okey });
    for (const [d, c] of [[v1, 'v1'], [v2, 'v2'], [v3, 'v3']] as const) remote.putDoc(d, c);
    fillers();
    const sync = await started();
    rmSync(path.join(root, 'Vorstand/Budget.txt'));
    settle();
    await sync.reconcileNow();
    expect(remote.writeOps()).toEqual([`patchDocument:${v3.okey}`, `patchDocument:${v2.okey}`]);
  });

  it('says so when an outage stops a chain delete part-way', async () => {
    const v1 = doc('v1', 'Budget', ['g1']);
    const v2 = doc('v2', 'Budget', ['g1'], { priorVersionKey: v1.okey });
    remote.putDoc(v1, 'v1');
    remote.putDoc(v2, 'v2');
    fillers();
    const sync = await started();
    remote.beforeWrite = (_op, key) => {
      if (key === v1.okey) throw new RemoteUnavailableError();
    };
    rmSync(path.join(root, 'Vorstand/Budget.txt'));
    settle();
    await sync.reconcileNow();
    expect(remote.writeOps()).toEqual([`patchDocument:${v2.okey}`]);
    expect(notes.some((n) => n[1].includes('teilweise'))).toBe(true);
    expect(sync.status().error).toBeDefined();
  });

  it('a refused rename puts the file back under its old name', async () => {
    remote.putDoc(doc('a', 'A', ['g1']), 'a');
    const sync = await started();
    renameSync(path.join(root, 'Vorstand/A.txt'), path.join(root, 'Vorstand/B.txt'));
    settle();
    await sync.reconcileNow();
    expect(remote.writes).toEqual([]);
    expect(read('Vorstand/A.txt')).toBe('a');
    expect(has('Vorstand/B.txt')).toBe(false);
    expect(notes).toHaveLength(1);
  });
});

describe('moving folders', () => {
  beforeEach(() => {
    remote.me = { ...ANNA, roles: { registered: true, contentAdmin: true, admin: true } };
  });

  const move = async (sync: TenantSync, from: string, to: string) => {
    renameSync(path.join(root, from), path.join(root, to));
    settle();
    await sync.reconcileNow();
    await sync.reconcileNow();
  };

  it('a root folder whose first parent no longer exists stays in the folder it was moved into', async () => {
    remote.putFolder(folder('f-asien', 'asien', ['gone-album']));
    remote.putDoc(doc('a', 'A', ['f-asien']), 'a');
    const sync = await started();
    expect(has('asien/A.txt')).toBe(true);

    mkdirSync(path.join(root, 'album'));
    await move(sync, 'asien', 'album/asien');

    const album = [...remote.folders.values()].find((f) => f.name === 'album');
    expect(remote.folders.get('f-asien')?.parents).toEqual([album?.okey]);
    expect(has('album/asien/A.txt')).toBe(true);
    expect(has('asien')).toBe(false);
  });

  describe('folders in a website album', () => {
    beforeEach(() => {
      remote.albumRoots = ['f-album'];
      remote.putFolder(folder('f-album', 'album', []));
      remote.putFolder(folder('f-natur', 'natur', ['f-album']));
      remote.putFolder(folder('f-other', 'other', []));
    });

    it('a new folder with an underscore in the album is not created, a valid one is', async () => {
      const sync = await started();
      mkdirSync(path.join(root, 'album/natur/safari_sambia'));
      mkdirSync(path.join(root, 'album/natur/safari-sambia'));
      mkdirSync(path.join(root, 'other/a_b'));
      settle();
      await sync.reconcileNow();
      const names = [...remote.folders.values()].map((f) => f.name);
      expect(names).toContain('safari-sambia');
      expect(names).toContain('a_b');
      expect(names).not.toContain('safari_sambia');
      expect(notes.some((n) => n[1] === DE.sync.albumName('album/natur/safari_sambia'))).toBe(true);
    });

    it('renaming an album folder to an invalid name rolls it back', async () => {
      remote.putDoc(doc('n', 'N', ['f-natur']), 'n');
      const sync = await started();
      await move(sync, 'album/natur', 'album/na_tur');
      expect(remote.folders.get('f-natur')?.name).toBe('natur');
      expect(has('album/natur/N.txt')).toBe(true);
      expect(has('album/na_tur')).toBe(false);
      expect(notes.some((n) => n[1] === DE.sync.albumName('album/na_tur'))).toBe(true);
    });

    it('moving a folder with an invalid name into the album rolls it back', async () => {
      remote.putFolder(folder('f-bad', 'a_b', ['f-other']));
      remote.putDoc(doc('b', 'B', ['f-bad']), 'b');
      const sync = await started();
      await move(sync, 'other/a_b', 'album/a_b');
      expect(remote.folders.get('f-bad')?.parents).toEqual(['f-other']);
      expect(has('other/a_b/B.txt')).toBe(true);
      expect(has('album/a_b')).toBe(false);
    });
  });

  it('a folder with a second parent stays where it was moved to, and keeps the second parent', async () => {
    remote.putFolder(folder('f-a', 'a', []));
    remote.putFolder(folder('f-b', 'b', []));
    remote.putFolder(folder('f-c', 'c', []));
    remote.putFolder(folder('f-sub', 'sub', ['f-a', 'f-b']));
    remote.putDoc(doc('s', 'S', ['f-sub']), 's');
    const sync = await started();

    await move(sync, 'a/sub', 'c/sub');

    expect(remote.folders.get('f-sub')?.parents).toEqual(['f-c', 'f-b']);
    expect(has('c/sub/S.txt')).toBe(true);
    expect(has('b/sub')).toBe(false);
  });

  it('a folder with a second parent moved to the top level stays there', async () => {
    remote.putFolder(folder('f-a', 'a', []));
    remote.putFolder(folder('f-b', 'b', []));
    remote.putFolder(folder('f-sub', 'sub', ['f-a', 'f-b']));
    remote.putDoc(doc('s', 'S', ['f-sub']), 's');
    const sync = await started();

    await move(sync, 'a/sub', 'sub');

    expect(remote.folders.get('f-sub')?.parents).toEqual([]);
    expect(has('sub/S.txt')).toBe(true);
    expect(has('b/sub')).toBe(false);
  });
});

describe('read-only marking', () => {
  it('marks files the person may not version read-only, others stay writable', async () => {
    remote.putDoc(doc('c', 'Alt', ['f-closed']), 'c');
    remote.putDoc(doc('a', 'A', ['g1']), 'a');
    await started();
    expect(statSync(path.join(root, 'Vorstand/Archiv/Alt.txt')).mode & 0o222).toBe(0);
    expect(statSync(path.join(root, 'Vorstand/A.txt')).mode & 0o200).toBe(0o200);
  });
});

describe('leaving a group', () => {
  it('uploads a pending edit first, then moves the group folder to the Trash and says so', async () => {
    remote.groups = [{ okey: 'g1', name: 'Vorstand' }, { okey: 'g2', name: 'Kasse' }];
    remote.putFolder(folder('g2', 'Kasse', ['scs-groups']));
    const kasse = doc('k1', 'Kassenbuch', ['g2']);
    remote.putDoc(kasse, 'k1');
    const sync = await started();
    expect(read('Kasse/Kassenbuch.txt')).toBe('k1');
    write('Kasse/Kassenbuch.txt', 'k2');
    remote.setGroups([{ okey: 'g1', name: 'Vorstand' }]);
    await sync.reconcileNow();
    expect(remote.writeOps()).toContain(`createDocument:${sha('k2')}`);
    expect(remote.writes.find((w) => w.op === 'createDocument')?.data).toMatchObject({ priorVersionKey: kasse.okey });
    expect(trashed).toEqual(['Kasse']);
    expect(has('Kasse')).toBe(false);
    expect(notes.some((n) => n[1].includes('Kasse'))).toBe(true);
    const writes = remote.writes.length;
    await sync.reconcileNow();
    expect(remote.writes).toHaveLength(writes);
  });

  it('does not act on a snapshot the server read does not confirm', async () => {
    remote.groups = [{ okey: 'g1', name: 'Vorstand' }, { okey: 'g2', name: 'Kasse' }];
    remote.putFolder(folder('g2', 'Kasse', ['scs-groups']));
    remote.putDoc(doc('k1', 'Kassenbuch', ['g2']), 'k1');
    const sync = await started();
    remote.serverGroups = [{ okey: 'g1', name: 'Vorstand' }, { okey: 'g2', name: 'Kasse' }];
    remote.setGroups([]);
    await sync.reconcileNow();
    expect(trashed).toEqual([]);
    expect(remote.writes).toEqual([]);
    expect(read('Kasse/Kassenbuch.txt')).toBe('k1');
    expect(has('Vorstand/Protokolle')).toBe(true);
    remote.serverGroups = [{ okey: 'g1', name: 'Vorstand' }];
    remote.setGroups([{ okey: 'g1', name: 'Vorstand' }]);
    await sync.reconcileNow();
    expect(trashed).toEqual(['Kasse']);
    expect(notes.some((n) => n[1].includes('Kasse'))).toBe(true);
  });
});

describe('StateStore', () => {
  it('writes atomically and reads back the same state', async () => {
    const store = new StateStore(local);
    const state = { version: 1 as const, base: [{ relPath: 'a', okey: 'k', folderKey: '', remoteHash: 'h', localHash: 'h', localMtimeMs: 1 }], names: [], refused: [], readOnly: [] };
    await store.save(state);
    expect(await store.load()).toMatchObject(state);
    expect(readdirSync(path.join(root, '.file-sync'))).toEqual(['state.json']);
  });

  it.each([
    ['not JSON', '{'],
    ['another version', '{"version":2,"base":[],"names":[]}'],
    ['a path that leaves the root', '{"version":1,"base":[{"relPath":"../x","okey":"k","folderKey":"","remoteHash":"","localHash":"","localMtimeMs":0}],"names":[]}'],
  ])('rejects %s as corrupt', async (_label, text) => {
    mkdirSync(path.join(root, '.file-sync'));
    writeFileSync(path.join(root, '.file-sync', 'state.json'), text);
    await expect(new StateStore(local).load()).rejects.toThrow(/state is unreadable/);
  });

  it('a start removes temp files a crash left behind', async () => {
    mkdirSync(path.join(root, '.file-sync'));
    writeFileSync(path.join(root, '.file-sync', 'state.json.dead.tmp'), '{');
    await started();
    expect(readdirSync(path.join(root, '.file-sync')).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });

  it('returns undefined when there is no state yet', async () => {
    expect(await new StateStore(local).load()).toBeUndefined();
  });
});

describe('final fix wave 2', () => {
  describe('I1 safe-save', () => {
    it('the atomic-save window (original renamed away to a temp name) writes nothing remotely', async () => {
      remote.putDoc(doc('v1', 'Budget', ['g1']), 'v1');
      fillers();
      const sync = await started();
      renameSync(path.join(root, 'Vorstand/Budget.txt'), path.join(root, 'Vorstand/~$Budget.txt'));
      await sync.reconcileNow();
      expect(remote.writes).toEqual([]);
    });

    it('a rename to a temp name that is not ignored waits too; once settled it is a real rename', async () => {
      const a = doc('v1', 'Budget', ['g1'], { authorKey: 'p-anna' });
      remote.putDoc(a, 'v1');
      fillers();
      const sync = await started();
      renameSync(path.join(root, 'Vorstand/Budget.txt'), path.join(root, 'Vorstand/Budget Kopie.txt'));
      await sync.reconcileNow();
      expect(remote.writes).toEqual([]);
      settle();
      await sync.reconcileNow();
      expect(remote.writeOps()).toEqual([`patchDocument:${a.okey}`]);
      expect(remote.writes[0].data).toMatchObject({ title: 'Budget Kopie' });
    });

    it('after the save settles it is a normal new version, no archive', async () => {
      const v1 = doc('v1', 'Budget', ['g1']);
      remote.putDoc(v1, 'v1');
      fillers();
      const sync = await started();
      renameSync(path.join(root, 'Vorstand/Budget.txt'), path.join(root, 'Vorstand/~$Budget.txt'));
      await sync.reconcileNow();
      write('Vorstand/Budget.txt', 'v2');
      rmSync(path.join(root, 'Vorstand/~$Budget.txt'));
      settle();
      await sync.reconcileNow();
      expect(remote.writeOps()).toEqual([`upload:tenant/${TENANT}/document/${sha('v2')}/Budget.txt`, `createDocument:${sha('v2')}`]);
      expect(remote.docs.get(v1.okey)?.isArchived).not.toBe(true);
    });

    it('a recent change reported by the watcher below the folder defers a delete', async () => {
      const a = doc('a', 'A', ['g1']);
      remote.putDoc(a, 'a');
      fillers();
      const sync = await started();
      rmSync(path.join(root, 'Vorstand/A.txt'));
      settle();
      touch('Vorstand/A.txt');
      await sync.reconcileNow();
      expect(remote.writes).toEqual([]);
      settle();
      await sync.reconcileNow();
      expect(remote.writeOps()).toEqual([`patchDocument:${a.okey}`]);
    });

    it('a file that is back right before the archive is not archived', async () => {
      remote.putDoc(doc('a', 'A', ['g1']), 'a');
      fillers();
      const sync = await started();
      rmSync(path.join(root, 'Vorstand/A.txt'));
      settle();
      afterScan = () => writeFileSync(path.join(root, 'Vorstand/A.txt'), 'a');
      await sync.reconcileNow();
      expect(remote.writes).toEqual([]);
    });
  });

  it('I2: a version a member cannot add to a second group leaves that group its copy', async () => {
    remote.groups = [{ okey: 'g1', name: 'Vorstand' }, { okey: 'g2', name: 'Kasse' }];
    remote.putFolder(folder('g2', 'Kasse', ['scs-groups'], false));
    const v1 = doc('v1', 'Budget', ['g1', 'g2']);
    remote.putDoc(v1, 'v1');
    fillers();
    const sync = await started();
    write('Vorstand/Budget.txt', 'v2');
    await sync.reconcileNow();
    expect(remote.docs.get(sha('v2'))?.folderKeys).toEqual(['g1']);
    await sync.reconcileNow();
    expect(trashed).toEqual([]);
    expect(read('Kasse/Budget.txt')).toBe('v1');
    expect(read('Vorstand/Budget.txt')).toBe('v2');
  });

  it('I2: deleting the new version never archives the older one still shown in another folder', async () => {
    remote.groups = [{ okey: 'g1', name: 'Vorstand' }, { okey: 'g2', name: 'Kasse' }];
    remote.putFolder(folder('g2', 'Kasse', ['scs-groups'], false));
    const v1 = doc('v1', 'Budget', ['g1', 'g2']);
    remote.putDoc(v1, 'v1');
    fillers();
    const sync = await started();
    write('Vorstand/Budget.txt', 'v2');
    await sync.reconcileNow();
    rmSync(path.join(root, 'Vorstand/Budget.txt'));
    settle();
    await sync.reconcileNow();
    expect(remote.docs.get(sha('v2'))?.isArchived).toBe(true);
    expect(remote.docs.get(v1.okey)?.isArchived).not.toBe(true);
    expect(read('Kasse/Budget.txt')).toBe('v1');
    expect(trashed).toEqual([]);
    expect(notes.some((n) => n[1].includes('anderen Ordner'))).toBe(true);
  });

  it('I3: a file of more than 100 MB is refused before it is read or uploaded, and not retried', async () => {
    const sync = await started();
    write('Vorstand/Gross.bin', '');
    truncateSync(path.join(root, 'Vorstand/Gross.bin'), 100 * 1024 * 1024 + 1);
    const old = new Date(Date.now() - 60_000);
    utimesSync(path.join(root, 'Vorstand/Gross.bin'), old, old);
    const reads = vi.spyOn(remote, 'readDocument');
    await sync.reconcileNow();
    expect(remote.writes).toEqual([]);
    expect(reads).not.toHaveBeenCalled();
    expect(notes).toHaveLength(1);
    expect(notes[0][1]).toContain('100 MB');
    expect(has('Vorstand/Gross (nicht hochgeladen).bin')).toBe(true);
    await sync.reconcileNow();
    expect(remote.writes).toEqual([]);
    expect(notes).toHaveLength(1);
  });

  it('I4: a volume without hard links still gets its downloads (copy instead)', async () => {
    remote.putDoc(doc('a', 'A', ['g1']), 'a');
    const link = vi.spyOn(fsp, 'link').mockRejectedValue(Object.assign(new Error('not supported'), { code: 'ENOTSUP' }));
    try {
      const sync = await started();
      expect(read('Vorstand/A.txt')).toBe('a');
      expect(sync.status().error).toBeUndefined();
    } finally {
      link.mockRestore();
    }
  });

  it('a local write error on one item skips it with one notice and the run goes on', async () => {
    const sync = await started();
    chmodSync(path.join(root, 'Vorstand/Archiv'), 0o555);
    try {
      remote.putFolder(folder('f-sub', 'Unter', ['f-closed']));
      remote.putDoc(doc('n', 'Neu', ['f-closed']), 'n');
      remote.putDoc(doc('ok', 'Gut', ['g1']), 'ok');
      await sync.reconcileNow();
      expect(sync.status().error).toBeUndefined();
      expect(read('Vorstand/Gut.txt')).toBe('ok');
      expect(notes.length).toBeGreaterThan(0);
      const count = notes.length;
      await sync.reconcileNow();
      expect(notes).toHaveLength(count);
    } finally {
      chmodSync(path.join(root, 'Vorstand/Archiv'), 0o755);
    }
  });

  it('I5: an unchanged tenant is not hashed again', async () => {
    remote.putDoc(doc('a', 'A', ['g1']), 'a');
    remote.putDoc(doc('b', 'B', ['f-prot']), 'b');
    const hashed: string[] = [];
    const counting = createLocalAdapter({
      tenantRoot: root,
      hash: async (abs) => {
        hashed.push(path.relative(root, abs));
        return createHash('sha256').update(readFileSync(abs)).digest('hex');
      },
      osascript: async (args) => void notes.push(args.slice(-2)),
    });
    const sync = new TenantSync({ tenantId: TENANT, remote, local: { ...counting, watch: () => () => undefined } });
    syncs.push(sync);
    await sync.start();
    await sync.reconcileNow();
    hashed.length = 0;
    await sync.reconcileNow();
    expect(hashed).toEqual([]);
    write('Vorstand/A.txt', 'a2');
    await sync.reconcileNow();
    expect(hashed).toContain('Vorstand/A.txt');
    expect(hashed).not.toContain('Vorstand/Protokolle/B.txt');
  });

  it('I6: a macOS package (.rtfd) is left alone: no folder, no upload, one notice', async () => {
    const sync = await started();
    mkdirSync(path.join(root, 'Vorstand/Notiz.rtfd'));
    write('Vorstand/Notiz.rtfd/TXT.rtf', 'rtf');
    await sync.reconcileNow();
    await sync.reconcileNow();
    expect(remote.writes).toEqual([]);
    expect(notes).toHaveLength(1);
    expect(has('Vorstand/Notiz.rtfd/TXT.rtf')).toBe(true);
  });

  it('I7: a dead listener drops the remembered sign-in, so a reconnect asks again', async () => {
    const sync = await started();
    expect(remote.resets).toBe(0);
    remote.failListeners(new Error('gone'));
    expect(remote.resets).toBe(1);
    expect(sync.status().error).toBe('gone');
  });

  it('M1: a save never creates the tenant root again', async () => {
    const sync = await started();
    rmSync(root, { recursive: true, force: true });
    await expect(new StateStore(local).save({ version: 1, base: [], names: [] })).rejects.toThrow();
    expect(existsSync(root)).toBe(false);
    await sync.reconcileNow();
    expect(existsSync(root)).toBe(false);
    expect(sync.status().paused).toBe('root-missing');
  });

  it('M3: the same content twice in one folder is noted once and not looked up again', async () => {
    remote.putDoc(doc('a', 'A', ['g1']), 'a');
    const sync = await started();
    write('Vorstand/A Kopie.txt', 'a');
    await sync.reconcileNow();
    expect(notes).toHaveLength(1);
    const reads = vi.spyOn(remote, 'readDocument');
    await sync.reconcileNow();
    expect(reads).not.toHaveBeenCalled();
    expect(notes).toHaveLength(1);
    expect(remote.writes).toEqual([]);
    expect(read('Vorstand/A Kopie.txt')).toBe('a');
  });
});
