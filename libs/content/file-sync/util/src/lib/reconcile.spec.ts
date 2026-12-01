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
    expect(r.actions).toEqual([{ op: 'download', entry: v2 }]);
  });

  it('local unchanged, remote changed (legacy fingerprint differs) → download', () => {
    const e = rFile('Vorstand/Budget.xlsx', 'v1', 'f1');
    const r = run([DIR, e], [lDir('Vorstand'), lFile('Vorstand/Budget.xlsx', 'v1')], BASE, new Map([['v1', 'other']]));
    expect(r.actions).toEqual([{ op: 'download', entry: e }]);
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
    expect(r.actions).toEqual([{ op: 'trashLocal', relPath: 'Vorstand/Budget.xlsx' }]);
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
    expect(r.actions).toEqual([{ op: 'trashLocal', relPath: 'Vorstand' }]);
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
    const trash: SyncAction[] = Array.from({ length: 21 }, (_, i) => ({ op: 'trashLocal', relPath: `f${i}.pdf` }));
    expect(applyBrake([...trash, download], 1000)).toEqual({ allowed: [download], paused: true });
    expect(applyBrake(trash.slice(1), 1000).paused).toBe(false);
  });

  it('counts removeFromFolder as a removal', () => {
    const removes: SyncAction[] = Array.from({ length: 3 }, (_, i) => ({ op: 'removeFromFolder', okey: `d${i}`, folderKey: 'f' }));
    expect(applyBrake(removes, 20).paused).toBe(true);
  });
});
