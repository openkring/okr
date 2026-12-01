import { describe, expect, it } from 'vitest';

import { BaseRecord, LocalFile, OlderVersion, SyncAction, applyBrake, conflictName, reconcile, remoteFingerprint } from './reconcile';
import { TreeEntry } from './sync.types';

// ---- builders --------------------------------------------------------------------------------
const rFile = (relPath: string, okey: string, folderKey: string): TreeEntry => ({ relPath, kind: 'file', okey, folderKey });
const rDir = (relPath: string, okey: string, folderKey: string): TreeEntry => ({ relPath, kind: 'folder', okey, folderKey });
const lFile = (relPath: string, hash: string): LocalFile => ({ relPath, hash, mtimeMs: 1, size: 1, isDir: false });
const lDir = (relPath: string): LocalFile => ({ relPath, hash: '', mtimeMs: 1, size: 0, isDir: true });
const bFile = (relPath: string, okey: string, folderKey: string, hash = okey): BaseRecord => ({ relPath, okey, folderKey, remoteHash: hash, localHash: hash, localMtimeMs: 1 });
const bDir = (relPath: string, okey: string, folderKey: string): BaseRecord => ({ relPath, okey, folderKey, remoteHash: '', localHash: '', localMtimeMs: 1 });
const hashes = (...okeys: string[]) => new Map(okeys.map(k => [k, k]));
const ctx = (olderVersions = new Map<string, OlderVersion[]>(), folderCount = new Map<string, number>()) => ({ firstName: 'Anna', today: '2026-12-01', olderVersions, folderCount });

// the synced state every row starts from: folder «Vorstand» (f1) with «Budget.xlsx» (v1)
const DIR = rDir('Vorstand', 'f1', '');
const BASE: BaseRecord[] = [bDir('Vorstand', 'f1', ''), bFile('Vorstand/Budget.xlsx', 'v1', 'f1')];

function run(remote: TreeEntry[], local: LocalFile[], base: BaseRecord[] = BASE, remoteHashes = hashes(...remote.filter(e => e.kind === 'file').map(e => e.okey)), olderVersions?: Map<string, OlderVersion[]>) {
  return reconcile(remote, remoteHashes, local, base, ctx(olderVersions));
}

// ---- decision table --------------------------------------------------------------------------
describe('reconcile — decision table', () => {
  it('local unchanged, remote changed (new head) → download', () => {
    const v2 = rFile('Vorstand/Budget.xlsx', 'v2', 'f1');
    const r = run([DIR, v2], [lDir('Vorstand'), lFile('Vorstand/Budget.xlsx', 'v1')], BASE, hashes('v2'), new Map([['v2', [{ okey: 'v1', hash: 'v1', archived: false }]]]));
    expect(r.actions).toEqual([{ op: 'download', entry: v2, replace: true }]);
  });

  it('local unchanged, remote changed (legacy fingerprint differs) → download', () => {
    const e = rFile('Vorstand/Budget.xlsx', 'v1', 'f1');
    const r = run([DIR, e], [lDir('Vorstand'), lFile('Vorstand/Budget.xlsx', 'v1')], BASE, new Map([['v1', 'other']]));
    expect(r.actions).toEqual([{ op: 'download', entry: e, replace: true }]);
  });

  it('local reverted to an older version of the chain → revertToVersion, no upload', () => {
    const v3 = rFile('Vorstand/Budget.xlsx', 'v3', 'f1');
    const older = new Map([['v3', [{ okey: 'v2', hash: 'v2', archived: false }, { okey: 'v1', hash: 'v1', archived: false }]]]);
    const base = [bDir('Vorstand', 'f1', ''), bFile('Vorstand/Budget.xlsx', 'v3', 'f1')];
    const r = run([DIR, v3], [lDir('Vorstand'), lFile('Vorstand/Budget.xlsx', 'v1')], base, hashes('v3'), older);
    expect(r.actions).toEqual([{ op: 'revertToVersion', okey: 'v1', archiveKeys: ['v3', 'v2'], restoreFirst: false }]);
  });

  it('revert to an archived older version restores it first', () => {
    const v2 = rFile('Vorstand/Budget.xlsx', 'v2', 'f1');
    const base = [bDir('Vorstand', 'f1', ''), bFile('Vorstand/Budget.xlsx', 'v2', 'f1')];
    const r = run([DIR, v2], [lDir('Vorstand'), lFile('Vorstand/Budget.xlsx', 'v1')], base, hashes('v2'), new Map([['v2', [{ okey: 'v1', hash: 'v1', archived: true }]]]));
    expect(r.actions).toEqual([{ op: 'revertToVersion', okey: 'v1', archiveKeys: ['v2'], restoreFirst: true }]);
  });

  it('local changed, remote unchanged → uploadVersion', () => {
    const r = run([DIR, rFile('Vorstand/Budget.xlsx', 'v1', 'f1')], [lDir('Vorstand'), lFile('Vorstand/Budget.xlsx', 'new')]);
    expect(r.actions).toEqual([{ op: 'uploadVersion', relPath: 'Vorstand/Budget.xlsx', priorKey: 'v1', folderKey: 'f1' }]);
  });

  it('both changed after a long offline period → exactly one download and one conflict copy', () => {
    const v2 = rFile('Vorstand/Budget.xlsx', 'v2', 'f1');
    const r = run([DIR, v2], [lDir('Vorstand'), lFile('Vorstand/Budget.xlsx', 'mine')], BASE, hashes('v2'), new Map([['v2', [{ okey: 'v1', hash: 'v1', archived: false }]]]));
    expect(r.actions).toEqual([
      { op: 'uploadConflictCopy', relPath: 'Vorstand/Budget.xlsx', conflictName: 'Budget (Konflikt Anna 2026-12-01).xlsx', folderKey: 'f1' },
      { op: 'download', entry: v2 },
    ]);
  });

  it('a revert while the remote also changed is a conflict, not a revert', () => {
    const v3 = rFile('Vorstand/Budget.xlsx', 'v3', 'f1');
    const base = [bDir('Vorstand', 'f1', ''), bFile('Vorstand/Budget.xlsx', 'v2', 'f1')];
    const older = new Map([['v3', [{ okey: 'v2', hash: 'v2', archived: false }, { okey: 'v1', hash: 'v1', archived: false }]]]);
    const r = run([DIR, v3], [lDir('Vorstand'), lFile('Vorstand/Budget.xlsx', 'v1')], base, hashes('v3'), older);
    expect(r.actions.map(a => a.op)).toEqual(['uploadConflictCopy', 'download']);
  });

  it('local missing, remote unchanged, doc in one tree folder → archiveRemote', () => {
    const r = run([DIR, rFile('Vorstand/Budget.xlsx', 'v1', 'f1')], [lDir('Vorstand')]);
    expect(r.actions).toEqual([{ op: 'archiveRemote', okey: 'v1' }]);
  });

  describe('a doc in two tree folders', () => {
    const remote = [DIR, rDir('Trainer', 'f2', ''), rFile('Vorstand/Budget.xlsx', 'v1', 'f1'), rFile('Trainer/Budget.xlsx', 'v1', 'f2')];
    const base = [...BASE, bDir('Trainer', 'f2', ''), bFile('Trainer/Budget.xlsx', 'v1', 'f2')];

    it('deleting one copy → removeFromFolder for that copy only', () => {
      const r = run(remote, [lDir('Vorstand'), lDir('Trainer'), lFile('Trainer/Budget.xlsx', 'v1')], base);
      expect(r.actions).toEqual([{ op: 'removeFromFolder', okey: 'v1', folderKey: 'f1' }]);
    });

    it('deleting the last copy → one archiveRemote', () => {
      const r = run(remote, [lDir('Vorstand'), lDir('Trainer')], base);
      expect(r.actions).toEqual([{ op: 'archiveRemote', okey: 'v1' }]);
    });
  });

  it('a member deletes a doc that also sits in a folder outside their tree → removeFromFolder, not archive', () => {
    const r = reconcile([DIR, rFile('Vorstand/Budget.xlsx', 'v1', 'f1')], hashes('v1'), [lDir('Vorstand')], BASE, ctx(undefined, new Map([['v1', 2]])));
    expect(r.actions).toEqual([{ op: 'removeFromFolder', okey: 'v1', folderKey: 'f1' }]);
  });

  it('a doc whose only folder is the deleted copy → archiveRemote (folderCount 1)', () => {
    const r = reconcile([DIR, rFile('Vorstand/Budget.xlsx', 'v1', 'f1')], hashes('v1'), [lDir('Vorstand')], BASE, ctx(undefined, new Map([['v1', 1]])));
    expect(r.actions).toEqual([{ op: 'archiveRemote', okey: 'v1' }]);
  });

  it('local missing, remote changed → download (edit beats delete)', () => {
    const v2 = rFile('Vorstand/Budget.xlsx', 'v2', 'f1');
    const r = run([DIR, v2], [lDir('Vorstand')], BASE, hashes('v2'), new Map([['v2', [{ okey: 'v1', hash: 'v1', archived: false }]]]));
    expect(r.actions).toEqual([{ op: 'download', entry: v2 }]);
  });

  it('local unchanged, remote missing → trashLocal', () => {
    const r = run([DIR], [lDir('Vorstand'), lFile('Vorstand/Budget.xlsx', 'v1')]);
    expect(r.actions).toEqual([{ op: 'trashLocal', relPath: 'Vorstand/Budget.xlsx', basePath: 'Vorstand/Budget.xlsx' }]);
  });

  it('local changed, remote missing → uploadNew (edit beats delete)', () => {
    const r = run([DIR], [lDir('Vorstand'), lFile('Vorstand/Budget.xlsx', 'mine')]);
    expect(r.actions).toEqual([{ op: 'uploadNew', relPath: 'Vorstand/Budget.xlsx', folderKey: 'f1' }]);
  });

  it('new local file → uploadNew; new local dir → createFolder; a file in it names the pending folder', () => {
    const r = run([DIR, rFile('Vorstand/Budget.xlsx', 'v1', 'f1')], [
      lDir('Vorstand'), lFile('Vorstand/Budget.xlsx', 'v1'), lFile('Vorstand/Neu.pdf', 'n1'), lFile('Lose.txt', 'n2'),
      lDir('Vorstand/Protokolle'), lFile('Vorstand/Protokolle/P1.pdf', 'n3'),
    ]);
    expect(r.actions).toEqual([
      { op: 'createFolder', relPath: 'Vorstand/Protokolle', parentKey: 'f1' },
      { op: 'uploadNew', relPath: 'Lose.txt', folderKey: '' },
      { op: 'uploadNew', relPath: 'Vorstand/Neu.pdf', folderKey: 'f1' },
      { op: 'uploadNew', relPath: 'Vorstand/Protokolle/P1.pdf', folderKey: 'new:Vorstand/Protokolle' },
    ]);
  });

  it('new remote file or folder → download', () => {
    const sub = rDir('Vorstand/Archiv', 'f3', 'f1');
    const doc = rFile('Vorstand/Archiv/Alt.pdf', 'a1', 'f3');
    const r = run([DIR, rFile('Vorstand/Budget.xlsx', 'v1', 'f1'), sub, doc], [lDir('Vorstand'), lFile('Vorstand/Budget.xlsx', 'v1')]);
    expect(r.actions).toEqual([{ op: 'download', entry: sub }, { op: 'download', entry: doc }]);
  });

  it('same content in the same place on both sides without base → nothing; different content → conflict', () => {
    const e = rFile('Vorstand/Budget.xlsx', 'v1', 'f1');
    const same = reconcile([DIR, e], hashes('v1'), [lDir('Vorstand'), lFile('Vorstand/Budget.xlsx', 'v1')], [], ctx());
    expect(same.actions).toEqual([]);
    const diff = reconcile([DIR, e], hashes('v1'), [lDir('Vorstand'), lFile('Vorstand/Budget.xlsx', 'mine')], [], ctx());
    expect(diff.actions).toEqual([
      { op: 'uploadConflictCopy', relPath: 'Vorstand/Budget.xlsx', conflictName: 'Budget (Konflikt Anna 2026-12-01).xlsx', folderKey: 'f1' },
      { op: 'download', entry: e },
    ]);
  });

  it('same hash moved to another folder, base path gone → moveRemote', () => {
    const remote = [DIR, rDir('Trainer', 'f2', ''), rFile('Vorstand/Budget.xlsx', 'v1', 'f1')];
    const base = [...BASE, bDir('Trainer', 'f2', '')];
    const r = run(remote, [lDir('Vorstand'), lDir('Trainer'), lFile('Trainer/Budget.xlsx', 'v1')], base);
    expect(r.actions).toEqual([{ op: 'moveRemote', okey: 'v1', from: 'f1', to: 'f2' }]);
  });

  it('same hash, same folder, new name → renameRemote', () => {
    const r = run([DIR, rFile('Vorstand/Budget.xlsx', 'v1', 'f1')], [lDir('Vorstand'), lFile('Vorstand/Budget 2027.xlsx', 'v1')]);
    expect(r.actions).toEqual([{ op: 'renameRemote', okey: 'v1', kind: 'file', newName: 'Budget 2027.xlsx' }]);
  });

  it('folder missing locally → archiveRemote on the folder, its file follows the «missing» row', () => {
    const r = run([DIR, rFile('Vorstand/Budget.xlsx', 'v1', 'f1')], []);
    expect(r.actions).toEqual([{ op: 'archiveRemote', okey: 'f1' }, { op: 'archiveRemote', okey: 'v1' }]);
  });

  it('folder renamed (same children) → renameRemote kind folder and nothing for the children', () => {
    const r = run([DIR, rFile('Vorstand/Budget.xlsx', 'v1', 'f1')], [lDir('Board'), lFile('Board/Budget.xlsx', 'v1')]);
    expect(r.actions).toEqual([{ op: 'renameRemote', okey: 'f1', kind: 'folder', newName: 'Board' }]);
  });
});

// ---- beyond the table ------------------------------------------------------------------------
describe('reconcile — paths, ordering, edge cases', () => {
  it('rejects local paths that are absolute or contain «..» and never acts on them', () => {
    const r = run([DIR, rFile('Vorstand/Budget.xlsx', 'v1', 'f1')], [
      lDir('Vorstand'), lFile('Vorstand/Budget.xlsx', 'v1'), lFile('/etc/passwd', 'x'), lFile('Vorstand/../../x.txt', 'y'), lFile('Vorstand/./z.txt', 'z'),
    ]);
    expect(r.actions).toEqual([]);
    expect(r.rejected).toEqual(['/etc/passwd', 'Vorstand/../../x.txt', 'Vorstand/./z.txt']);
  });

  it('never produces a relPath with a «.»/«..» segment or a leading «/»', () => {
    const r = run([DIR], [lFile('../evil.txt', 'e'), lDir('/abs'), lFile('ok.txt', 'o')]);
    const paths = r.actions.flatMap(a => ('relPath' in a ? [a.relPath] : 'entry' in a ? [a.entry.relPath] : []));
    expect(paths).toEqual(['ok.txt']);
  });

  it('a folder moved into another folder (same children) → moveRemote for the folder and nothing for its files', () => {
    const remote = [DIR, rDir('Trainer', 'f2', ''), rFile('Vorstand/Budget.xlsx', 'v1', 'f1')];
    const base = [...BASE, bDir('Trainer', 'f2', '')];
    const r = run(remote, [lDir('Trainer'), lDir('Trainer/Vorstand'), lFile('Trainer/Vorstand/Budget.xlsx', 'v1')], base);
    expect(r.actions).toEqual([{ op: 'moveRemote', okey: 'f1', from: '', to: 'f2' }]);
  });

  it('a remote rename of an unchanged file → renameLocal', () => {
    const r = run([DIR, rFile('Vorstand/Budget neu.xlsx', 'v1', 'f1')], [lDir('Vorstand'), lFile('Vorstand/Budget.xlsx', 'v1')]);
    expect(r.actions).toEqual([{ op: 'renameLocal', from: 'Vorstand/Budget.xlsx', to: 'Vorstand/Budget neu.xlsx' }]);
  });

  it('a remote folder rename → one renameLocal for the folder, none for its files', () => {
    const r = run([rDir('Board', 'f1', ''), rFile('Board/Budget.xlsx', 'v1', 'f1')], [lDir('Vorstand'), lFile('Vorstand/Budget.xlsx', 'v1')]);
    expect(r.actions).toEqual([{ op: 'renameLocal', from: 'Vorstand', to: 'Board' }]);
  });

  it('a folder deleted remotely is trashed locally as one item', () => {
    const r = run([], [lDir('Vorstand'), lFile('Vorstand/Budget.xlsx', 'v1')]);
    expect(r.actions).toEqual([{ op: 'trashLocal', relPath: 'Vorstand', basePath: 'Vorstand' }]);
  });

  it('keeps a remotely deleted folder whose file was edited locally: recreates it and uploads into it', () => {
    const r = run([], [lDir('Vorstand'), lFile('Vorstand/Budget.xlsx', 'mine')]);
    expect(r.actions).toEqual([
      { op: 'createFolder', relPath: 'Vorstand', parentKey: '' },
      { op: 'uploadNew', relPath: 'Vorstand/Budget.xlsx', folderKey: 'new:Vorstand' },
    ]);
  });

  it('does not archive a locally deleted folder that gained a remote file', () => {
    const doc = rFile('Vorstand/Neu.pdf', 'n1', 'f1');
    const r = run([DIR, rFile('Vorstand/Budget.xlsx', 'v1', 'f1'), doc], []);
    expect(r.actions).toEqual([{ op: 'download', entry: DIR }, { op: 'download', entry: doc }, { op: 'archiveRemote', okey: 'v1' }]);
  });

  it('two different local edits of one multi-folder doc → one version, one conflict copy (no forked chain)', () => {
    const remote = [DIR, rDir('Trainer', 'f2', ''), rFile('Vorstand/Budget.xlsx', 'v1', 'f1'), rFile('Trainer/Budget.xlsx', 'v1', 'f2')];
    const base = [...BASE, bDir('Trainer', 'f2', ''), bFile('Trainer/Budget.xlsx', 'v1', 'f2')];
    const r = run(remote, [lDir('Vorstand'), lDir('Trainer'), lFile('Vorstand/Budget.xlsx', 'a'), lFile('Trainer/Budget.xlsx', 'b')], base);
    expect(r.actions).toEqual([
      { op: 'uploadConflictCopy', relPath: 'Vorstand/Budget.xlsx', conflictName: 'Budget (Konflikt Anna 2026-12-01).xlsx', folderKey: 'f1' },
      { op: 'uploadVersion', relPath: 'Trainer/Budget.xlsx', priorKey: 'v1', folderKey: 'f2' },
      { op: 'download', entry: remote[2] },
    ]);
  });

  it('a conflict copy does not take a name that already exists in the folder, remote or local', () => {
    const v2 = rFile('Vorstand/Budget.xlsx', 'v2', 'f1');
    const old = rFile('Vorstand/Budget (Konflikt Anna 2026-12-01).xlsx', 'c1', 'f1');
    const base = [...BASE, bFile('Vorstand/Budget (Konflikt Anna 2026-12-01).xlsx', 'c1', 'f1')];
    const r = run([DIR, v2, old], [
      lDir('Vorstand'), lFile('Vorstand/Budget.xlsx', 'mine'), lFile('Vorstand/Budget (Konflikt Anna 2026-12-01).xlsx', 'c1'),
      lFile('Vorstand/Budget (Konflikt Anna 2026-12-01) (2).xlsx', 'n9'),
    ], base, hashes('v2', 'c1'), new Map([['v2', [{ okey: 'v1', hash: 'v1', archived: false }]]]));
    expect(r.actions.find(a => a.op === 'uploadConflictCopy')).toEqual(
      { op: 'uploadConflictCopy', relPath: 'Vorstand/Budget.xlsx', conflictName: 'Budget (Konflikt Anna 2026-12-01) (3).xlsx', folderKey: 'f1' },
    );
  });

  it('is deterministic: shuffled input gives the same output', () => {
    const remote = [DIR, rDir('Trainer', 'f2', ''), rFile('Vorstand/Budget.xlsx', 'v1', 'f1'), rFile('Trainer/X.pdf', 'x1', 'f2')];
    const base = [...BASE, bDir('Trainer', 'f2', '')];
    const local = [lDir('Vorstand'), lFile('Vorstand/Budget.xlsx', 'new'), lFile('A.txt', 'a'), lFile('Z.txt', 'z'), lDir('Neu')];
    const a = run(remote, local, base);
    const b = run([...remote].reverse(), [...local].reverse(), [...base].reverse());
    expect(b.actions).toEqual(a.actions);
    expect(a.actions.map(x => x.op)).toEqual(['createFolder', 'uploadNew', 'uploadNew', 'uploadVersion', 'download', 'download']);
  });
});

// ---- review round 1: data-loss cases ---------------------------------------------------------
/** Applies the renameLocal actions in order to a path → content map, as the engine would; fails on an occupied target. */
function applyRenames(files: Record<string, string>, actions: SyncAction[]): Record<string, string> {
  const fs = { ...files };
  for (const a of actions) {
    if (a.op !== 'renameLocal') continue;
    expect(fs[a.to], `rename target ${a.to} is occupied`).toBeUndefined();
    fs[a.to] = fs[a.from];
    delete fs[a.from];
  }
  return fs;
}
const K = (name: string) => `${name} (Konflikt Anna 2026-12-01)`;

describe('reconcile — a doc replaced remotely at the same path', () => {
  it('local unchanged: the new doc replaces the file in place, nothing is trashed', () => {
    const k2 = rFile('Vorstand/Budget.xlsx', 'k2', 'f1');
    const r = run([DIR, k2], [lDir('Vorstand'), lFile('Vorstand/Budget.xlsx', 'v1')]);
    expect(r.actions).toEqual([{ op: 'download', entry: k2, replace: true }]);
  });

  it('local changed: the local edit becomes a conflict copy, the new doc is downloaded', () => {
    const k2 = rFile('Vorstand/Budget.xlsx', 'k2', 'f1');
    const r = run([DIR, k2], [lDir('Vorstand'), lFile('Vorstand/Budget.xlsx', 'mine')]);
    expect(r.actions).toEqual([
      { op: 'uploadConflictCopy', relPath: 'Vorstand/Budget.xlsx', conflictName: `${K('Budget')}.xlsx`, folderKey: 'f1' },
      { op: 'download', entry: k2 },
    ]);
  });
});

describe('reconcile — a local rename never lands on an occupied path', () => {
  it('remote rename onto a new local file: the local file moves aside and is uploaded from there', () => {
    const r = run([DIR, rFile('Vorstand/P.xlsx', 'v1', 'f1')], [lDir('Vorstand'), lFile('Vorstand/Budget.xlsx', 'v1'), lFile('Vorstand/P.xlsx', 'mine')]);
    expect(r.actions).toEqual([
      { op: 'renameLocal', from: 'Vorstand/P.xlsx', to: `Vorstand/${K('P')}.xlsx` },
      { op: 'renameLocal', from: 'Vorstand/Budget.xlsx', to: 'Vorstand/P.xlsx' },
      { op: 'uploadNew', relPath: `Vorstand/${K('P')}.xlsx`, folderKey: 'f1' },
    ]);
  });

  it('remote folder rename onto a new local folder: the local folder moves aside and is created from there', () => {
    const r = run([rDir('Board', 'f1', ''), rFile('Board/Budget.xlsx', 'v1', 'f1')], [
      lDir('Vorstand'), lFile('Vorstand/Budget.xlsx', 'v1'), lDir('Board'), lFile('Board/X.pdf', 'x'),
    ]);
    expect(r.actions).toEqual([
      { op: 'createFolder', relPath: K('Board'), parentKey: '' },
      { op: 'renameLocal', from: 'Board', to: K('Board') },
      { op: 'renameLocal', from: 'Vorstand', to: 'Board' },
      { op: 'uploadNew', relPath: `${K('Board')}/X.pdf`, folderKey: `new:${K('Board')}` },
    ]);
  });

  it('a remote name swap A ↔ B goes through a free temporary name', () => {
    const base = [bDir('Vorstand', 'f1', ''), bFile('Vorstand/A.xlsx', 'a', 'f1'), bFile('Vorstand/B.xlsx', 'b', 'f1')];
    const r = run([DIR, rFile('Vorstand/A.xlsx', 'b', 'f1'), rFile('Vorstand/B.xlsx', 'a', 'f1')], [lDir('Vorstand'), lFile('Vorstand/A.xlsx', 'a'), lFile('Vorstand/B.xlsx', 'b')], base);
    expect(r.actions).toEqual([
      { op: 'renameLocal', from: 'Vorstand/B.xlsx', to: `Vorstand/${K('B')}.xlsx` },
      { op: 'renameLocal', from: 'Vorstand/A.xlsx', to: 'Vorstand/B.xlsx' },
      { op: 'renameLocal', from: `Vorstand/${K('B')}.xlsx`, to: 'Vorstand/A.xlsx' },
    ]);
    expect(applyRenames({ 'Vorstand/A.xlsx': 'a', 'Vorstand/B.xlsx': 'b' }, r.actions)).toEqual({ 'Vorstand/A.xlsx': 'b', 'Vorstand/B.xlsx': 'a' });
  });

  it('a remote rename 3-cycle A → B → C → A ends with every file in its place', () => {
    const base = [bDir('Vorstand', 'f1', ''), bFile('Vorstand/A', 'a', 'f1'), bFile('Vorstand/B', 'b', 'f1'), bFile('Vorstand/C', 'c', 'f1')];
    const remote = [DIR, rFile('Vorstand/B', 'a', 'f1'), rFile('Vorstand/C', 'b', 'f1'), rFile('Vorstand/A', 'c', 'f1')];
    const r = run(remote, [lDir('Vorstand'), lFile('Vorstand/A', 'a'), lFile('Vorstand/B', 'b'), lFile('Vorstand/C', 'c')], base);
    expect(r.actions.every(a => a.op === 'renameLocal')).toBe(true);
    expect(applyRenames({ 'Vorstand/A': 'a', 'Vorstand/B': 'b', 'Vorstand/C': 'c' }, r.actions)).toEqual({ 'Vorstand/A': 'c', 'Vorstand/B': 'a', 'Vorstand/C': 'b' });
  });

  it('a conflict copy does not take the name an aside rename took in the same run', () => {
    const v2 = rFile('Vorstand/P.xlsx', 'v2', 'f1');
    const r = run([DIR, v2], [lDir('Vorstand'), lFile('Vorstand/Budget.xlsx', 'edited'), lFile('Vorstand/P.xlsx', 'mine')], BASE, hashes('v2'), new Map([['v2', [{ okey: 'v1', hash: 'v1', archived: false }]]]));
    expect(r.actions).toEqual([
      { op: 'renameLocal', from: 'Vorstand/P.xlsx', to: `Vorstand/${K('P')}.xlsx` },
      { op: 'renameLocal', from: 'Vorstand/Budget.xlsx', to: 'Vorstand/P.xlsx' },
      { op: 'uploadConflictCopy', relPath: 'Vorstand/P.xlsx', conflictName: `${K('P')} (2).xlsx`, folderKey: 'f1' },
      { op: 'uploadNew', relPath: `Vorstand/${K('P')}.xlsx`, folderKey: 'f1' },
      { op: 'download', entry: v2 },
    ]);
  });
});

describe('reconcile — a download never lands on a new local file', () => {
  it('a doc deleted locally but edited and renamed remotely onto a new local file: the local file moves aside and is uploaded', () => {
    const k1 = rFile('B', 'k1', '');
    const r = reconcile([k1], new Map([['k1', 'new']]), [lFile('B', 'mine')], [bFile('A', 'k1', '', 'old')], ctx());
    expect(r.actions).toEqual([
      { op: 'renameLocal', from: 'B', to: K('B') },
      { op: 'uploadNew', relPath: K('B'), folderKey: '' },
      { op: 'download', entry: k1 },
    ]);
  });
});

describe('reconcile — a folder replaced remotely by a new one with the same name', () => {
  const f9 = rDir('Vorstand', 'f9', '');

  it('empty: the local folder is adopted, nothing is trashed or created', () => {
    expect(run([f9], [lDir('Vorstand')], [bDir('Vorstand', 'f1', '')]).actions).toEqual([]);
  });

  it('with an unchanged old file inside: only that file is trashed', () => {
    expect(run([f9], [lDir('Vorstand'), lFile('Vorstand/Budget.xlsx', 'v1')]).actions).toEqual([{ op: 'trashLocal', relPath: 'Vorstand/Budget.xlsx', basePath: 'Vorstand/Budget.xlsx' }]);
  });

  it('with children: new remote children are downloaded, local edits upload into the new folder', () => {
    const n = rFile('Vorstand/Neu.pdf', 'n1', 'f9');
    const r = run([f9, n], [lDir('Vorstand'), lFile('Vorstand/Budget.xlsx', 'mine')]);
    expect(r.actions).toEqual([
      { op: 'uploadNew', relPath: 'Vorstand/Budget.xlsx', folderKey: 'f9' },
      { op: 'download', entry: n },
    ]);
  });

  it('with the same doc inside the new folder: nothing to do', () => {
    expect(run([f9, rFile('Vorstand/Budget.xlsx', 'v1', 'f9')], [lDir('Vorstand'), lFile('Vorstand/Budget.xlsx', 'v1')]).actions).toEqual([]);
  });
});

describe('reconcile — file vs folder at one path, ambiguous moves', () => {
  it('a local folder and a remote file at the same path without base: neither side acts, the path is reported', () => {
    const r = reconcile([rFile('X', 'x1', '')], hashes('x1'), [lDir('X'), lFile('X/a.txt', 'a')], [], ctx());
    expect(r.actions).toEqual([]);
    expect(r.conflicts).toEqual(['X']);
  });

  it('a local file and a remote folder at the same path without base: neither side acts', () => {
    const r = reconcile([rDir('Y', 'fy', ''), rFile('Y/z.pdf', 'z', 'fy')], hashes('z'), [lFile('Y', 'y')], [], ctx());
    expect(r.actions).toEqual([]);
    expect(r.conflicts).toEqual(['Y']);
  });

  it('two new files with the deleted file\'s content: no move guess, archive + two new uploads', () => {
    const remote = [DIR, rDir('Trainer', 'f2', ''), rFile('Vorstand/Budget.xlsx', 'v1', 'f1')];
    const base = [...BASE, bDir('Trainer', 'f2', '')];
    const r = run(remote, [lDir('Vorstand'), lDir('Trainer'), lFile('Trainer/Budget.xlsx', 'v1'), lFile('Kopie.xlsx', 'v1')], base);
    expect(r.actions).toEqual([
      { op: 'uploadNew', relPath: 'Kopie.xlsx', folderKey: '' },
      { op: 'uploadNew', relPath: 'Trainer/Budget.xlsx', folderKey: 'f2' },
      { op: 'archiveRemote', okey: 'v1' },
    ]);
  });

  it('an empty file is never taken for a move', () => {
    const empty: LocalFile = { relPath: 'Vorstand/Leer.txt', hash: 'e0', mtimeMs: 1, size: 0, isDir: false };
    const base = [bDir('Vorstand', 'f1', ''), bFile('Vorstand/Alt.txt', 'e0', 'f1')];
    const r = run([DIR, rFile('Vorstand/Alt.txt', 'e0', 'f1')], [lDir('Vorstand'), empty], base);
    expect(r.actions).toEqual([{ op: 'uploadNew', relPath: 'Vorstand/Leer.txt', folderKey: 'f1' }, { op: 'archiveRemote', okey: 'e0' }]);
  });
});

describe('conflictName', () => {
  it('numbers the copy when the conflict name is already taken (case-insensitive)', () => {
    const taken = new Set(['Budget (Konflikt Anna 2026-12-01).xlsx', 'budget (konflikt anna 2026-12-01) (2).XLSX']);
    expect(conflictName('Budget.xlsx', 'Anna', '2026-12-01', taken)).toBe('Budget (Konflikt Anna 2026-12-01) (3).xlsx');
  });

  it('puts the marker before the extension', () => {
    expect(conflictName('Budget.xlsx', 'Anna', '2026-12-01')).toBe('Budget (Konflikt Anna 2026-12-01).xlsx');
  });
  it('handles a name without extension', () => {
    expect(conflictName('Notizen', 'Anna', '2026-12-01')).toBe('Notizen (Konflikt Anna 2026-12-01)');
  });
});

describe('remoteFingerprint', () => {
  it('is the hash when the document has one', () => {
    expect(remoteFingerprint({ okey: 'k', hash: 'abc', size: 3, dateOfDocLastUpdate: '20261201' })).toBe('abc');
  });
  it('falls back to okey + size + last update for a legacy document', () => {
    expect(remoteFingerprint({ okey: 'k', hash: '', size: 3, dateOfDocLastUpdate: '20261201' })).toBe('legacy:k:3:20261201');
  });
});

// ---- brake -----------------------------------------------------------------------------------
describe('applyBrake', () => {
  const archives = (n: number): SyncAction[] => Array.from({ length: n }, (_, i) => ({ op: 'archiveRemote', okey: `d${i}` }));
  const download: SyncAction = { op: 'download', entry: rFile('a.pdf', 'a', '') };

  it('an empty local folder against 50 base records pauses and lets no archive through', () => {
    const remote: TreeEntry[] = [];
    const base: BaseRecord[] = [];
    for (let i = 0; i < 50; i++) {
      remote.push(rFile(`f${i}.pdf`, `d${i}`, ''));
      base.push(bFile(`f${i}.pdf`, `d${i}`, ''));
    }
    const { actions } = reconcile(remote, hashes(...remote.map(e => e.okey)), [], base, ctx());
    expect(actions.filter(a => a.op === 'archiveRemote')).toHaveLength(50);
    const braked = applyBrake(actions, base.length);
    expect(braked.paused).toBe(true);
    expect(braked.allowed.some(a => a.op === 'archiveRemote' || a.op === 'removeFromFolder')).toBe(false);
  });

  it('20 archives of 1000 tracked → not paused', () => {
    const r = applyBrake([...archives(20), download], 1000);
    expect(r).toEqual({ allowed: [...archives(20), download], paused: false });
  });

  it('21 archives of 1000 tracked → paused, other actions still allowed', () => {
    expect(applyBrake([...archives(21), download], 1000)).toEqual({ allowed: [download], paused: true });
  });

  it('3 of 20 tracked (15 %) → paused; 2 of 20 (10 %) → not paused', () => {
    expect(applyBrake(archives(3), 20).paused).toBe(true);
    expect(applyBrake(archives(2), 20).paused).toBe(false);
  });

  it('counts trashLocal as a removal: 21 of 1000 → paused, no trash allowed', () => {
    const trash: SyncAction[] = Array.from({ length: 21 }, (_, i) => ({ op: 'trashLocal', relPath: `f${i}.pdf`, basePath: `f${i}.pdf` }));
    expect(applyBrake([...trash, download], 1000)).toEqual({ allowed: [download], paused: true });
    expect(applyBrake(trash.slice(1), 1000).paused).toBe(false);
  });

  it('counts the versions a revert archives: 25 reverts of 1000 → paused, no revert allowed', () => {
    const reverts: SyncAction[] = Array.from({ length: 25 }, (_, i) => ({ op: 'revertToVersion', okey: `o${i}`, archiveKeys: [`h${i}`], restoreFirst: false }));
    expect(applyBrake([...reverts, download], 1000)).toEqual({ allowed: [download], paused: true });
  });

  it('weights a folder trash by the tracked items below it: remote archives a folder with 500 of 1000 → paused', () => {
    const base: BaseRecord[] = [bDir('V', 'fv', ''), bDir('W', 'fw', '')];
    const local: LocalFile[] = [lDir('V'), lDir('W')];
    const remote: TreeEntry[] = [rDir('W', 'fw', '')];
    for (let i = 0; i < 500; i++) {
      base.push(bFile(`V/f${i}.pdf`, `v${i}`, 'fv'));
      local.push(lFile(`V/f${i}.pdf`, `v${i}`));
    }
    for (let i = 0; i < 498; i++) {
      base.push(bFile(`W/f${i}.pdf`, `w${i}`, 'fw'));
      local.push(lFile(`W/f${i}.pdf`, `w${i}`));
      remote.push(rFile(`W/f${i}.pdf`, `w${i}`, 'fw'));
    }
    const { actions } = reconcile(remote, hashes(...remote.map(e => e.okey)), local, base, ctx());
    expect(actions).toEqual([{ op: 'trashLocal', relPath: 'V', basePath: 'V' }]);
    expect(applyBrake(actions, base.length, base)).toEqual({ allowed: [], paused: true });
  });

  describe('a folder trash below a folder renamed in the same run is weighted by its base path', () => {
    // remote renames P → Q and archives P/V, which holds `files` tracked files of 1000
    const setup = (files: number, renamed: boolean) => {
      const base: BaseRecord[] = [bDir('P', 'fp', ''), bDir('P/V', 'fv', 'fp')];
      const local: LocalFile[] = [lDir('P'), lDir('P/V')];
      for (let i = 0; i < files; i++) {
        base.push(bFile(`P/V/f${i}`, `k${i}`, 'fv'));
        local.push(lFile(`P/V/f${i}`, `k${i}`));
      }
      const { actions } = reconcile([rDir(renamed ? 'Q' : 'P', 'fp', '')], new Map(), local, base, ctx());
      return { actions, paused: applyBrake(actions, 1000, base).paused };
    };

    it('500 files after the parent rename → trashLocal carries the base path and the brake pauses', () => {
      const { actions, paused } = setup(500, true);
      expect(actions).toEqual([{ op: 'renameLocal', from: 'P', to: 'Q' }, { op: 'trashLocal', relPath: 'Q/V', basePath: 'P/V' }]);
      expect(paused).toBe(true);
    });

    it('500 files without a parent rename → paused', () => {
      const { actions, paused } = setup(500, false);
      expect(actions).toEqual([{ op: 'trashLocal', relPath: 'P/V', basePath: 'P/V' }]);
      expect(paused).toBe(true);
    });

    it('5 files after the parent rename → not paused (6 of 1000)', () => {
      expect(setup(5, true).paused).toBe(false);
    });
  });

  it('counts removeFromFolder as a removal', () => {
    const removes: SyncAction[] = Array.from({ length: 3 }, (_, i) => ({ op: 'removeFromFolder', okey: `d${i}`, folderKey: 'f' }));
    expect(applyBrake(removes, 20).paused).toBe(true);
  });
});
