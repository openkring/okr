import { describe, expect, it } from 'vitest';

import { MindmapNode } from '@okr/shared-models';

import { dropTargetAt, layoutMindmap, MIN_NODE_SIZE, MindmapLayout, NodeSize, neighbourKey, PlacedNode, splitIndex } from './mindmap.layout';
import { addChild, createNode, patchNode } from './mindmap.tree';

/** the same numbers in every run */
function random(seed: number): () => number {
  let state = seed;
  return () => (state = (state * 16807) % 2147483647) / 2147483647;
}

function randomMap(seed: number, count: number): { nodes: MindmapNode[]; sizes: Map<string, NodeSize> } {
  const next = random(seed);
  let nodes = [createNode('', 'centre', 'r')];
  for (let i = 1; i < count; i++) nodes = addChild(nodes, nodes[Math.floor(next() * nodes.length)].key, `t${i}`).nodes;
  const sizes = new Map(nodes.map(n => [n.key, { w: 40 + next() * 220, h: 20 + next() * 90 }]));
  return { nodes: nodes.map(n => ({ ...n, collapsed: next() < 0.1 })), sizes };
}

function overlaps(a: PlacedNode, b: PlacedNode): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/** r → a (a1, a2), b, c, d; all of one size */
function sample(): { nodes: MindmapNode[]; layout: MindmapLayout; at: (key: string) => PlacedNode } {
  const n = (key: string, parent: string, rank: string): MindmapNode => ({ ...createNode(parent, key, key), rank });
  const nodes = [n('r', '', ''), n('a', 'r', 'B'), n('b', 'r', 'D'), n('c', 'r', 'F'), n('d', 'r', 'H'), n('a1', 'a', 'B'), n('a2', 'a', 'D')];
  const layout = layoutMindmap(nodes, new Map(nodes.map(node => [node.key, { w: 100, h: 40 }])));
  return { nodes, layout, at: key => layout.nodes.find(place => place.key === key) as PlacedNode };
}

describe('layoutMindmap', () => {
  it('never lets two topics overlap', () => {
    for (let seed = 1; seed <= 100; seed++) {
      const { nodes, sizes } = randomMap(seed, 60);
      const places = layoutMindmap(nodes, sizes).nodes;
      const pair = places.flatMap((a, i) => places.slice(i + 1).map(b => [a, b])).find(([a, b]) => overlaps(a, b));
      expect(pair, `seed ${seed}`).toBeUndefined();
    }
    const big = randomMap(7, 300);
    const places = layoutMindmap(big.nodes.map(n => ({ ...n, collapsed: false })), big.sizes).nodes;
    expect(places).toHaveLength(300);
    expect(places.some((a, i) => places.slice(i + 1).some(b => overlaps(a, b)))).toBe(false);
  });

  it('puts the first main branches right and the rest left, from top to bottom', () => {
    const { at } = sample();
    expect(['a', 'b', 'c', 'd'].map(key => at(key).side)).toEqual(['right', 'right', 'left', 'left']);
    expect(at('a').y).toBeLessThan(at('b').y);
    expect(at('c').y).toBeLessThan(at('d').y);
    expect(at('c').x + at('c').w).toBeLessThan(at('r').x);
  });

  it('centres a topic on its subtopics', () => {
    const { at } = sample();
    expect(at('a').y).toBeCloseTo((at('a1').y + at('a2').y) / 2);
    expect(at('r').x + at('r').w / 2).toBe(0);
  });

  it('numbers the main branches and passes the number on', () => {
    const { at } = sample();
    expect(['r', 'a', 'a2', 'd'].map(key => at(key).branch)).toEqual([-1, 0, 0, 3]);
  });

  it('draws one line per shown topic, thicker near the centre', () => {
    const { layout } = sample();
    expect(layout.edges).toHaveLength(6);
    const width = (key: string): number => layout.edges.find(edge => edge.key === key)?.width ?? 0;
    expect(width('a')).toBeGreaterThan(width('a1'));
  });

  it('hides a folded branch and counts it', () => {
    const { nodes } = sample();
    const layout = layoutMindmap(patchNode(nodes, 'a', { collapsed: true }), new Map());
    expect(layout.nodes.map(place => place.key)).not.toContain('a1');
    expect(layout.nodes.find(place => place.key === 'a')).toMatchObject({ hidden: 2, childCount: 2 });
  });

  it('gives a topic that is not measured yet, or has no name, the least size', () => {
    expect(layoutMindmap([createNode('', '', 'r')], new Map([['r', { w: 2, h: 0 }]])).nodes[0]).toMatchObject(MIN_NODE_SIZE);
  });

  it('answers an empty list with an empty layout', () => {
    expect(layoutMindmap([], new Map()).nodes).toEqual([]);
  });
});

describe('splitIndex', () => {
  it('cuts where both sides are closest in height', () => {
    expect(splitIndex([100, 10, 10, 10], 0)).toBe(1);
    expect(splitIndex([10, 10, 10, 100], 0)).toBe(3);
    expect(splitIndex([10, 10], 0)).toBe(1);
  });

  it('prefers the right side', () => {
    expect(splitIndex([10], 0)).toBe(1);
    expect(splitIndex([10, 10, 10], 0)).toBe(2);
    expect(splitIndex([], 0)).toBe(0);
  });
});

describe('neighbourKey', () => {
  it('goes outwards, back to the centre and along the level', () => {
    const { layout } = sample();
    expect(neighbourKey(layout, 'a', 'left')).toBe('r');
    expect(neighbourKey(layout, 'c', 'right')).toBe('r');
    expect(['a1', 'a2']).toContain(neighbourKey(layout, 'a', 'right'));
    expect(neighbourKey(layout, 'a', 'down')).toBe('b');
    expect(neighbourKey(layout, 'a', 'up')).toBeUndefined();
    expect(['c', 'd']).toContain(neighbourKey(layout, 'r', 'left'));
    expect(neighbourKey(layout, 'b', 'right')).toBeUndefined();
  });
});

describe('dropTargetAt', () => {
  const middle = (p: PlacedNode): [number, number] => [p.x + p.w / 2, p.y + p.h / 2];

  it('drops on the middle of a topic as its last subtopic', () => {
    const { layout, at } = sample();
    expect(dropTargetAt(layout, 'd', ...middle(at('a')))).toMatchObject({ parentKey: 'a', index: 2, place: 'inside' });
    expect(dropTargetAt(layout, 'a1', ...middle(at('a')))).toMatchObject({ parentKey: 'a', index: 1, place: 'inside' });
  });

  it('drops on an edge before or after the topic', () => {
    const { layout, at } = sample();
    const b = at('b');
    expect(dropTargetAt(layout, 'd', b.x + 5, b.y + 1)).toMatchObject({ parentKey: 'r', index: 1, place: 'before' });
    expect(dropTargetAt(layout, 'a', b.x + 5, b.y + b.h + 3)).toMatchObject({ parentKey: 'r', index: 1, place: 'after' });
  });

  it('offers neither its own branch nor empty space', () => {
    const { layout, at } = sample();
    expect(dropTargetAt(layout, 'a', at('a1').x + 50, at('a1').y + 5)).toBeUndefined();
    expect(dropTargetAt(layout, 'a', 5000, 5000)).toBeUndefined();
  });
});
