import { describe, expect, it } from 'vitest';
import { FolderModel } from '@okr/shared-models';

import { buildFolderTreeRows, descendantFolderKeys, emptyFolderKeys, initiallyCollapsed, rootFolders, sortFoldersByName, visibleTreeRows } from './folder-tree.util';

function folder(okey: string, name: string, parents: string[] = []): FolderModel {
  const f = new FolderModel('scs');
  f.okey = okey;
  f.name = name;
  f.parents = parents;
  return f;
}

const shape = (rows: ReturnType<typeof buildFolderTreeRows>) => rows.map(r => `${'-'.repeat(r.depth)}${r.folder.name}${r.isMatch ? '' : '*'}`);

describe('buildFolderTreeRows', () => {
  const folders = [
    folder('b', 'Bilder'),
    folder('b24', '2024', ['b']),
    folder('b23', '2023', ['b']),
    folder('b23s', 'Sommer', ['b23']),
    folder('a', 'Archiv'),
    folder('d', 'dokumente'),
  ];

  it('returns an empty list for no folders', () => {
    expect(buildFolderTreeRows([])).toEqual([]);
  });

  it('nests subfolders under their parent, siblings sorted by name', () => {
    expect(shape(buildFolderTreeRows(folders))).toEqual([
      'Archiv', 'Bilder', '-2023', '--Sommer', '-2024', 'dokumente',
    ]);
  });

  it('does not depend on the input order', () => {
    expect(shape(buildFolderTreeRows([...folders].reverse()))).toEqual(shape(buildFolderTreeRows(folders)));
  });

  it('shows a folder whose parent is missing as a top-level folder', () => {
    expect(shape(buildFolderTreeRows([folder('x', 'Verwaist', ['gone']), folder('a', 'Archiv')]))).toEqual(['Archiv', 'Verwaist']);
  });

  it('places a folder with several parents once, under the first parent', () => {
    const rows = buildFolderTreeRows([folder('p1', 'Eins'), folder('p2', 'Zwei'), folder('c', 'Kind', ['p2', 'p1'])]);
    expect(shape(rows)).toEqual(['Eins', 'Zwei', '-Kind']);
  });

  it('ignores a folder that names itself as parent', () => {
    expect(shape(buildFolderTreeRows([folder('s', 'Selbst', ['s'])]))).toEqual(['Selbst']);
  });

  it('shows every folder of a parent cycle exactly once', () => {
    const rows = buildFolderTreeRows([folder('x', 'X', ['y']), folder('y', 'Y', ['x'])]);
    expect(rows.map(r => r.folder.okey).sort()).toEqual(['x', 'y']);
    expect(shape(rows)).toEqual(['X', '-Y']);
  });

  it('keeps the ancestors of a matching subfolder visible, marked as not matching', () => {
    const rows = buildFolderTreeRows(folders, f => f.name === 'Sommer');
    expect(shape(rows)).toEqual(['Bilder*', '-2023*', '--Sommer']);
  });

  it('does not add the subfolders of a matching folder unless they match', () => {
    const rows = buildFolderTreeRows(folders, f => f.name === 'Bilder' || f.name === '2024');
    expect(shape(rows)).toEqual(['Bilder', '-2024']);
  });

  it('returns nothing when no folder matches', () => {
    expect(buildFolderTreeRows(folders, () => false)).toEqual([]);
  });
});

describe('rootFolders', () => {
  it('returns the top-level folders sorted by name, without their subfolders', () => {
    const result = rootFolders([folder('b', 'Bilder'), folder('a', 'Archiv'), folder('c', '2024', ['b'])]);
    expect(result.map(f => f.okey)).toEqual(['a', 'b']);
  });

  it('treats a folder whose parent is missing as a root folder', () => {
    expect(rootFolders([folder('x', 'Verwaist', ['gone'])]).map(f => f.okey)).toEqual(['x']);
  });

  it('shows a parent cycle once', () => {
    expect(rootFolders([folder('x', 'X', ['y']), folder('y', 'Y', ['x'])]).map(f => f.okey)).toEqual(['x']);
  });

  it('returns nothing for no folders', () => {
    expect(rootFolders([])).toEqual([]);
  });
});

describe('descendantFolderKeys', () => {
  const tree = [folder('v', 'Vorstand'), folder('p', 'Protokolle', ['v']), folder('p26', '2026', ['p']), folder('b', 'Budget', ['v']), folder('a', 'Anlässe')];

  it('returns every folder below the start, not the start itself', () => {
    expect([...descendantFolderKeys(tree, 'v')].sort()).toEqual(['b', 'p', 'p26']);
    expect([...descendantFolderKeys(tree, 'p')]).toEqual(['p26']);
    expect([...descendantFolderKeys(tree, 'a')]).toEqual([]);
  });

  it('returns every folder for the virtual root', () => {
    expect(descendantFolderKeys(tree, 'root').size).toBe(5);
  });

  it('terminates on a parent cycle', () => {
    expect([...descendantFolderKeys([folder('x', 'X', ['y']), folder('y', 'Y', ['x'])], 'x')]).toEqual(['y']);
  });
});

describe('emptyFolderKeys', () => {
  const tree = [folder('v', 'Vorstand'), folder('p', 'Protokolle', ['v']), folder('p26', '2026', ['p']), folder('b', 'Budget', ['v']), folder('a', 'Anlässe')];

  it('finds folders without files in them or below them', () => {
    const counts = new Map([['p26', 3]]);
    expect([...emptyFolderKeys(tree, counts)].sort()).toEqual(['a', 'b']);
  });

  it('counts a folder empty when only its sub-folders are, and keeps a folder with own files', () => {
    expect([...emptyFolderKeys(tree, new Map([['v', 1]]))].sort()).toEqual(['a', 'b', 'p', 'p26']);
  });

  it('terminates on a parent cycle', () => {
    expect([...emptyFolderKeys([folder('x', 'X', ['y']), folder('y', 'Y', ['x'])], new Map())].sort()).toEqual(['x', 'y']);
  });
});

describe('visibleTreeRows / initiallyCollapsed', () => {
  const rows = buildFolderTreeRows([folder('v', 'Vorstand'), folder('p', 'Protokolle', ['v']), folder('p26', '2026', ['p']), folder('b', 'Budget', ['v']), folder('a', 'Anlässe')]);
  const names = (r: ReturnType<typeof visibleTreeRows>) => r.map(x => `${x.folder.name}${x.hasChildren ? '+' : ''}`);

  it('shows everything when nothing is collapsed, marking folders with sub-folders', () => {
    expect(names(visibleTreeRows(rows, new Set()))).toEqual(['Anlässe', 'Vorstand+', 'Budget', 'Protokolle+', '2026']);
  });

  it('hides the subtree of a collapsed folder but keeps its row', () => {
    expect(names(visibleTreeRows(rows, new Set(['v'])))).toEqual(['Anlässe', 'Vorstand+']);
    expect(names(visibleTreeRows(rows, new Set(['p'])))).toEqual(['Anlässe', 'Vorstand+', 'Budget', 'Protokolle+']);
  });

  it('collapses every folder with sub-folders except the path to the selected one', () => {
    expect([...initiallyCollapsed(rows, '')].sort()).toEqual(['p', 'v']);
    expect([...initiallyCollapsed(rows, 'p26')].sort()).toEqual([]);
    expect([...initiallyCollapsed(rows, 'b')].sort()).toEqual(['p']);
  });
});

describe('sortFoldersByName', () => {
  const folders = [folder('m', 'Mai 9'), folder('n', 'Mai 10'), folder('a', 'archiv'), folder('b', 'Bilder')];

  it('sorts by name A→Z, case-insensitive and numeric («9» before «10»), without changing the input', () => {
    expect(sortFoldersByName(folders).map(f => f.okey)).toEqual(['a', 'b', 'm', 'n']);
    expect(folders.map(f => f.okey)).toEqual(['m', 'n', 'a', 'b']);
  });

  it('reverses the order when ascending is false', () => {
    expect(sortFoldersByName(folders, false).map(f => f.okey)).toEqual(['n', 'm', 'b', 'a']);
  });
});

describe('buildFolderTreeRows descending', () => {
  it('orders the siblings on every level Z→A, children still under their parent', () => {
    const folders = [folder('b', 'Bilder'), folder('b24', '2024', ['b']), folder('b23', '2023', ['b']), folder('a', 'Archiv')];
    expect(shape(buildFolderTreeRows(folders, undefined, false))).toEqual(['Bilder', '-2024', '-2023', 'Archiv']);
  });
});
