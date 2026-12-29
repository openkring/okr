import { describe, expect, it } from 'vitest';

import { MindmapNode } from '@okr/shared-models';

import {
  addChild, addSibling, canMove, childrenOf, createNode, deleteNode, descendantKeys, moveNode, nodeByKey, normalizeNodes,
  patchNode, rootOf, selectionAfterDelete, shownKey, toggleCollapsed,
} from './mindmap.tree';

function node(key: string, parentKey: string, rank = '', extra: Partial<MindmapNode> = {}): MindmapNode {
  return { ...createNode(parentKey, key, key), rank, ...extra };
}

/** r → a (a1, a2), b, c */
function tree(): MindmapNode[] {
  return [node('r', ''), node('a', 'r', 'B'), node('b', 'r', 'D'), node('c', 'r', 'F'), node('a1', 'a', 'B'), node('a2', 'a', 'D')];
}

const names = (nodes: MindmapNode[], parent: string): string[] => childrenOf(nodes, parent).map(n => n.name);

/** every operation must leave its input alone, or the undo steps would change with it */
function frozen(nodes: MindmapNode[]): MindmapNode[] {
  nodes.forEach(n => Object.freeze(n));
  return Object.freeze(nodes) as MindmapNode[];
}

describe('reading', () => {
  it('finds the centre and orders subtopics by rank', () => {
    expect(rootOf(tree())?.key).toBe('r');
    expect(names([...tree()].reverse(), 'r')).toEqual(['a', 'b', 'c']);
  });

  it('collects everything below a topic', () => {
    expect([...descendantKeys(tree(), 'r')].sort()).toEqual(['a', 'a1', 'a2', 'b', 'c']);
    expect(descendantKeys(tree(), 'b').size).toBe(0);
  });
});

describe('adding', () => {
  it('adds a subtopic at the end and opens a folded parent', () => {
    const { nodes, key } = addChild(frozen(patchNode(tree(), 'a', { collapsed: true })), 'a', 'new');
    expect(names(nodes, 'a')).toEqual(['a1', 'a2', 'new']);
    expect(nodeByKey(nodes, key)?.name).toBe('new');
    expect(nodeByKey(nodes, 'a')?.collapsed).toBe(false);
  });

  it('adds a sibling right after the topic', () => {
    expect(names(addSibling(frozen(tree()), 'a', 'new').nodes, 'r')).toEqual(['a', 'new', 'b', 'c']);
  });

  it('gives the centre a subtopic instead of a sibling', () => {
    expect(names(addSibling(tree(), 'r', 'new').nodes, 'r')).toEqual(['a', 'b', 'c', 'new']);
  });

  it('numbers siblings afresh when their ranks are missing or equal', () => {
    const nodes = [node('r', ''), node('a', 'r'), node('b', 'r'), node('c', 'r')];
    expect(names(addSibling(nodes, 'b', 'new').nodes, 'r')).toEqual(['a', 'b', 'new', 'c']);
  });
});

describe('moving', () => {
  it('moves a branch with everything below it', () => {
    const nodes = moveNode(frozen(tree()), 'a', 'b', 0);
    expect(names(nodes, 'r')).toEqual(['b', 'c']);
    expect(names(nodes, 'b')).toEqual(['a']);
    expect(names(nodes, 'a')).toEqual(['a1', 'a2']);
  });

  it('changes the order among siblings', () => {
    expect(names(moveNode(tree(), 'a', 'r', 1), 'r')).toEqual(['b', 'a', 'c']);
    expect(names(moveNode(tree(), 'c', 'r', 0), 'r')).toEqual(['c', 'a', 'b']);
  });

  it('opens a folded new parent', () => {
    expect(nodeByKey(moveNode(patchNode(tree(), 'a', { collapsed: true }), 'b', 'a', 2), 'a')?.collapsed).toBe(false);
  });

  it('refuses the centre, itself and its own branch', () => {
    for (const [key, parent] of [['r', 'a'], ['a', 'a'], ['a', 'a1'], ['a', 'gone']]) {
      expect(canMove(tree(), key, parent)).toBe(false);
      expect(moveNode(tree(), key, parent, 0)).toEqual(tree());
    }
  });

  it('keeps the order over many moves to the same place', () => {
    let nodes = tree();
    for (let i = 0; i < 200; i++) nodes = moveNode(nodes, i % 2 === 0 ? 'c' : 'b', 'r', 1);
    expect(names(nodes, 'r')).toEqual(['a', 'b', 'c']);
  });
});

describe('deleting and folding', () => {
  it('deletes the whole branch, never the centre', () => {
    expect(deleteNode(frozen(tree()), 'a').map(n => n.key)).toEqual(['r', 'b', 'c']);
    expect(deleteNode(tree(), 'r')).toEqual(tree());
  });

  it('selects the next sibling, else the previous one, else the parent', () => {
    expect(selectionAfterDelete(tree(), 'a')).toBe('b');
    expect(selectionAfterDelete(tree(), 'c')).toBe('b');
    expect(selectionAfterDelete([node('r', ''), node('a', 'r', 'B')], 'a')).toBe('r');
  });

  it('folds only topics with subtopics', () => {
    expect(nodeByKey(toggleCollapsed(frozen(tree()), 'a'), 'a')?.collapsed).toBe(true);
    expect(nodeByKey(toggleCollapsed(tree(), 'b'), 'b')?.collapsed).toBe(false);
  });

  it('drops a stored colour that is not a hex colour', () => {
    const colorAfter = (color: string): string | undefined => normalizeNodes([{ ...createNode('', 'X', 'r'), color }])[0].color;
    expect(colorAfter('#FFe08a')).toBe('#FFe08a');
    expect(colorAfter('url(https://example.com/x.png)')).toBe('');
    expect(colorAfter('#fff url(//example.com/x)')).toBe('');
  });

  it('never folds the central topic, not even a stored one', () => {
    const rootKey = tree().find(node => node.parentKey === '')?.key ?? '';
    expect(nodeByKey(toggleCollapsed(tree(), rootKey), rootKey)?.collapsed).toBe(false);
    const stored = tree().map(node => node.key === rootKey ? { ...node, collapsed: true } : node);
    expect(nodeByKey(normalizeNodes(stored), rootKey)?.collapsed).toBe(false);
  });
});

describe('shownKey', () => {
  it('answers the topic itself, the outermost folded one above it, or nothing', () => {
    expect(shownKey(tree(), 'a1')).toBe('a1');
    expect(shownKey(patchNode(tree(), 'a', { collapsed: true }), 'a1')).toBe('a');
    expect(shownKey(patchNode(patchNode(tree(), 'a', { collapsed: true }), 'r', { collapsed: true }), 'a1')).toBe('r');
    expect(shownKey(patchNode(tree(), 'a', { collapsed: true }), 'a')).toBe('a');
    expect(shownKey(tree(), 'gone')).toBe('');
  });
});

describe('normalizeNodes', () => {
  it('leaves a proper tree as it is', () => {
    expect(normalizeNodes(tree())).toEqual(tree());
  });

  it('gives an empty map a centre', () => {
    expect(normalizeNodes(undefined, 'Map')).toMatchObject([{ parentKey: '', name: 'Map' }]);
  });

  it('puts a topic with a lost parent and a second centre under the centre', () => {
    const nodes = normalizeNodes([node('r', ''), node('x', 'gone'), node('r2', ''), node('y', 'r2')]);
    expect(names(nodes, 'r')).toEqual(['x', 'r2']);
    expect(names(nodes, 'r2')).toEqual(['y']);
  });

  it('opens loops', () => {
    const nodes = normalizeNodes([node('r', ''), node('x', 'z'), node('y', 'x'), node('z', 'y'), node('self', 'self')]);
    expect(descendantKeys(nodes, 'r').size).toBe(4);
    expect(names(nodes, 'r')).toEqual(['x', 'self']);
  });

  it('survives a map that is only a loop', () => {
    const nodes = normalizeNodes([node('x', 'y'), node('y', 'x')]);
    expect(descendantKeys(nodes, rootOf(nodes)?.key ?? '').size).toBe(2);
  });

  it('separates double keys and fills missing fields', () => {
    const nodes = normalizeNodes([{ key: 'r', parentKey: '' }, { key: 'a', parentKey: 'r' }, { key: 'a', parentKey: 'r' }]);
    expect(nodes.map(n => n.key)).toEqual(['r', 'a', 'a-2']);
    expect(nodes[1]).toEqual({ key: 'a', parentKey: 'r', rank: '', name: '', color: '', url: '', note: '', collapsed: false });
  });
});
