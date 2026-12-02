import { describe, expect, it } from 'vitest';
import { DocumentModel, FolderModel } from '@okr/shared-models';

import { buildTree } from './sync-tree';
import { SyncScope } from './sync.types';

function folder(okey: string, name: string, parents: string[] = [], archived = false): FolderModel {
  const f = new FolderModel('scs');
  f.okey = okey;
  f.name = name;
  f.parents = parents;
  f.isArchived = archived;
  return f;
}

function doc(okey: string, title: string, folderKeys: string[], opts: { prior?: string; archived?: boolean; created?: string } = {}): DocumentModel {
  const d = new DocumentModel('scs');
  d.okey = okey;
  d.title = title;
  d.fullPath = `scs/doc/${okey}.pdf`;
  d.folderKeys = folderKeys;
  d.priorVersionKey = opts.prior ?? '';
  d.isArchived = opts.archived ?? false;
  d.dateOfDocCreation = opts.created ?? '';
  return d;
}

const groups = [{ okey: 'g1', name: 'Vorstand' }, { okey: 'g2', name: 'Trainer' }];
const admin: SyncScope = { kind: 'admin' };
const paths = (r: ReturnType<typeof buildTree>) => r.entries.map(e => `${e.kind === 'folder' ? 'D' : 'F'} ${e.relPath}`);

describe('buildTree', () => {
  const folders = [folder('g1', 'g1-intern'), folder('g1p', 'Protokolle', ['g1']), folder('g2', 'g2-intern'), folder('x', 'Allgemein')];

  it('shows a member only the trees of their groups, named by the group', () => {
    const r = buildTree(folders, [doc('d1', 'Doc', ['g1p']), doc('d2', 'Other', ['g2']), doc('loose', 'Loose', [])], groups, { kind: 'member', groupKeys: ['g1'] }, []);
    expect(paths(r)).toEqual(['D Vorstand', 'D Vorstand/Protokolle', 'F Vorstand/Protokolle/Doc.pdf']);
  });

  it('skips a member group without a folder', () => {
    const r = buildTree(folders, [], groups, { kind: 'member', groupKeys: ['nope'] }, []);
    expect(r.entries).toEqual([]);
  });

  it('shows an admin the root folders and the loose files at the root', () => {
    const r = buildTree(folders, [doc('loose', 'Lose', []), doc('in', 'Drin', ['x']), doc('gone', 'Weg', ['deleted'])], groups, admin, []);
    expect(paths(r)).toEqual([
      'D Allgemein', 'F Allgemein/Drin.pdf', 'D g1-intern', 'D g1-intern/Protokolle', 'D g2-intern', 'F Lose.pdf', 'F Weg.pdf',
    ]);
    expect(r.entries.find(e => e.okey === 'loose')?.folderKey).toBe('');
  });

  it('hides archived folders (with their subtree) and archived documents', () => {
    const r = buildTree([folder('a', 'A'), folder('b', 'B', ['a'], true), folder('c', 'C', ['b'])], [doc('d', 'D', ['a'], { archived: true })], [], admin, []);
    expect(paths(r)).toEqual(['D A', 'D C']);
  });

  it('shows a live document whose only folder is archived at the admin root (as the 1.189 browser)', () => {
    const r = buildTree([folder('a', 'A', [], true)], [doc('d', 'Waise', ['a'])], [], admin, []);
    expect(paths(r)).toEqual(['F Waise.pdf']);
  });

  it('does not let a skipped top folder take a name slot', () => {
    // g2 sits below g1 and is also a member group: it shows once, under g1; "Trainer" stays free at the top
    const fs = [folder('g1', 'x'), folder('g2', 'x', ['g1']), folder('g3', 'x')];
    const gs = [{ okey: 'g1', name: 'Vorstand' }, { okey: 'g2', name: 'Trainer' }, { okey: 'g3', name: 'Trainer' }];
    const r = buildTree(fs, [], gs, { kind: 'member', groupKeys: ['g1', 'g2', 'g3'] }, []);
    expect(paths(r)).toEqual(['D Vorstand', 'D Vorstand/x', 'D Trainer']);
  });

  it('does not let a path escape the sync root', () => {
    const r = buildTree([folder('a', '..'), folder('b', 'b', ['a'])], [doc('d', '../x', ['b'])], [], admin, []);
    expect(paths(r)).toEqual(['D Ohne Namen', 'D Ohne Namen/b', 'F Ohne Namen/b/_.-x.pdf']);
  });

  it('hides a document that a newer version supersedes', () => {
    const r = buildTree([folder('a', 'A')], [doc('v1', 'Alt', ['a']), doc('v2', 'Neu', ['a'], { prior: 'v1' })], [], admin, []);
    expect(paths(r)).toEqual(['D A', 'F A/Neu.pdf']);
  });

  it('keeps an older version visible when its successor is archived', () => {
    const r = buildTree([folder('a', 'A')], [doc('v1', 'Alt', ['a']), doc('v2', 'Neu', ['a'], { prior: 'v1', archived: true })], [], admin, []);
    expect(paths(r)).toEqual(['D A', 'F A/Alt.pdf']);
  });

  it('lists a document in two folders twice with the same okey', () => {
    const r = buildTree(folders, [doc('d', 'Beides', ['g1', 'g2'])], groups, { kind: 'member', groupKeys: ['g1', 'g2'] }, []);
    expect(paths(r)).toContain('F Vorstand/Beides.pdf');
    expect(paths(r)).toContain('F Trainer/Beides.pdf');
    expect(r.entries.filter(e => e.okey === 'd')).toHaveLength(2);
  });

  it('puts a folder with two parents under parents[0] only', () => {
    const r = buildTree([folder('a', 'A'), folder('b', 'B'), folder('c', 'C', ['a', 'b'])], [], [], admin, []);
    expect(paths(r)).toEqual(['D A', 'D A/C', 'D B']);
  });

  it('terminates on a parent cycle', () => {
    const r = buildTree([folder('a', 'A', ['b']), folder('b', 'B', ['a'])], [], [], admin, []);
    expect(paths(r)).toEqual(['D A', 'D A/B']);
  });

  it('suffixes duplicates and keeps the suffix after the first one is deleted', () => {
    const a = doc('a', 'Protokoll', ['x'], { created: '1' });
    const b = doc('b', 'Protokoll', ['x'], { created: '2' });
    const first = buildTree([folder('x', 'X')], [a, b], [], admin, []);
    expect(paths(first)).toEqual(['D X', 'F X/Protokoll.pdf', 'F X/Protokoll (2).pdf']);
    const second = buildTree([folder('x', 'X')], [b], [], admin, first.names);
    expect(paths(second)).toEqual(['D X', 'F X/Protokoll (2).pdf']);
  });

  it('keeps a folder and a file with the same name apart', () => {
    const r = buildTree([folder('x', 'Bericht.pdf')], [doc('d', 'Bericht', [])], [], admin, []);
    expect(paths(r)).toEqual(['D Bericht.pdf', 'F Bericht (2).pdf']);
  });

  it('makes names path-safe', () => {
    const r = buildTree([folder('x', 'a/b:c')], [], [], admin, []);
    expect(paths(r)).toEqual(['D a-b-c']);
  });

  it('hides a superseded version only in the folders its successor is in (I2)', () => {
    // a member's new version only got g1; the copy in g2 is still the version there
    const old = doc('v1', 'Budget', ['g1', 'g2']);
    const next = doc('v2', 'Budget', ['g1'], { prior: 'v1' });
    const r = buildTree([folder('g1', 'g1-intern'), folder('g2', 'g2-intern')], [old, next], groups, { kind: 'member', groupKeys: ['g1', 'g2'] }, []);
    expect(r.entries.filter(e => e.kind === 'file').map(e => `${e.relPath}=${e.okey}`)).toEqual(['Vorstand/Budget.pdf=v2', 'Trainer/Budget.pdf=v1']);
  });

  it('hides a superseded loose document only when its successor is loose too (I2)', () => {
    const r = buildTree([folder('x', 'X')], [doc('v1', 'Lose', []), doc('v2', 'Lose', ['x'], { prior: 'v1' })], [], admin, []);
    expect(paths(r)).toEqual(['D X', 'F X/Lose.pdf', 'F Lose.pdf']);
    const both = buildTree([folder('x', 'X')], [doc('v1', 'Lose', []), doc('v2', 'Lose', [], { prior: 'v1' })], [], admin, []);
    expect(both.entries.filter(e => e.kind === 'file').map(e => e.okey)).toEqual(['v2']);
  });
});
