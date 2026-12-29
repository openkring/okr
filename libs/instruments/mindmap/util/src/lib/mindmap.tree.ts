import { MindmapNode } from '@okr/shared-models';
import { rankBetween, rankForIndex } from '@okr/shared-util-core';

import { isHexColor } from './mindmap.color';

/*
 * The tree operations of a mindmap. The tree is a flat list (`parentKey` + `rank`). Every function returns a new list
 * and leaves its input alone, so each result can be kept as an undo step.
 */

/** The result of adding a topic: the new list and the key of the new topic. */
export interface AddedNode {
  nodes: MindmapNode[];
  key: string;
}

/** A topic with every field set. */
export function createNode(parentKey: string, name = '', key: string = crypto.randomUUID()): MindmapNode {
  return { key, parentKey, rank: '', name, color: '', url: '', note: '', collapsed: false };
}

/*-------------------------- reading --------------------------------*/

/** The central topic. */
export function rootOf(nodes: readonly MindmapNode[]): MindmapNode | undefined {
  return nodes.find(node => node.parentKey === '');
}

export function nodeByKey(nodes: readonly MindmapNode[], key: string): MindmapNode | undefined {
  return nodes.find(node => node.key === key);
}

function byRank(a: MindmapNode, b: MindmapNode): number {
  return a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0; // plain comparison: ranks are not words
}

/** All subtopics by parent, each list in its order. Topics of equal rank keep their order in the list. */
export function childrenByParent(nodes: readonly MindmapNode[]): Map<string, MindmapNode[]> {
  const result = new Map<string, MindmapNode[]>();
  for (const node of nodes) {
    const list = result.get(node.parentKey);
    if (list) list.push(node); else result.set(node.parentKey, [node]);
  }
  for (const list of result.values()) list.sort(byRank);
  return result;
}

/** The direct subtopics of a topic, in their order. */
export function childrenOf(nodes: readonly MindmapNode[], key: string): MindmapNode[] {
  return nodes.filter(node => node.parentKey === key && node.key !== key).sort(byRank);
}

/** The keys of all topics below a topic (without itself). */
export function descendantKeys(nodes: readonly MindmapNode[], key: string): Set<string> {
  const children = childrenByParent(nodes);
  const found = new Set<string>();
  const open = [key];
  while (open.length > 0) {
    for (const child of children.get(open.pop() as string) ?? []) {
      if (child.key === key || found.has(child.key)) continue;
      found.add(child.key);
      open.push(child.key);
    }
  }
  return found;
}

/*-------------------------- repair --------------------------------*/

/**
 * A list that is a proper tree: one central topic, unique keys, no loops, every topic reachable, every field set.
 * Two people saving at the same time (the last save wins) or an older document must never make a map unreadable,
 * so whatever has no valid place moves directly under the central topic. Nothing is dropped.
 */
export function normalizeNodes(nodes: readonly Partial<MindmapNode>[] | undefined, rootName = ''): MindmapNode[] {
  const used = new Set<string>();
  const uniqueKey = (wanted: string): string => {
    let key = wanted;
    for (let i = 2; used.has(key); i++) key = `${wanted}-${i}`;
    used.add(key);
    return key;
  };
  const list: MindmapNode[] = (nodes ?? []).map((node, i) => ({
    ...createNode('', '', ''), ...node, key: uniqueKey(node.key || `node-${i}`), color: isHexColor(node.color) ? node.color : '',
  }));

  let root = list.find(node => node.parentKey === '')
    ?? list.find(node => !used.has(node.parentKey));
  if (!root) {
    root = createNode('', rootName, uniqueKey('root'));
    list.unshift(root);
  }
  root.parentKey = '';
  root.collapsed = false; // folded, it would hide the whole map
  const rootKey = root.key;
  for (const node of list) {
    if (node.key !== rootKey && !used.has(node.parentKey)) node.parentKey = rootKey; // a second centre or a lost parent
  }

  // what the centre does not reach is a loop: open it at its first topic
  const children = childrenByParent(list);
  const reached = new Set<string>();
  const reach = (start: string): void => {
    const open = [start];
    while (open.length > 0) {
      const key = open.pop() as string;
      if (reached.has(key)) continue;
      reached.add(key);
      for (const child of children.get(key) ?? []) open.push(child.key);
    }
  };
  reach(rootKey);
  for (const node of list) {
    if (reached.has(node.key)) continue;
    node.parentKey = rootKey;
    reach(node.key);
  }
  return list;
}

/*-------------------------- changing --------------------------------*/

export function patchNode(nodes: readonly MindmapNode[], key: string, patch: Partial<MindmapNode>): MindmapNode[] {
  return nodes.map(node => node.key === key ? { ...node, ...patch, key: node.key } : node);
}

/** Puts a topic at a position among the subtopics of `parentKey` (counted without itself). */
function placeAt(nodes: readonly MindmapNode[], key: string, parentKey: string, index: number): MindmapNode[] {
  const siblings = childrenOf(nodes, parentKey).filter(node => node.key !== key);
  const at = Math.max(0, Math.min(index, siblings.length));
  const lower = siblings[at - 1]?.rank;
  const upper = siblings[at]?.rank;
  const hasRoom = lower !== '' && upper !== '' && (lower === undefined || upper === undefined || lower < upper);
  if (hasRoom) return patchNode(nodes, key, { parentKey, rank: rankBetween(lower, upper) });

  // missing or equal ranks: number all siblings afresh
  const order = siblings.map(node => node.key);
  order.splice(at, 0, key);
  const ranks = new Map(order.map((k, i) => [k, rankForIndex(i)]));
  return nodes.map(node => ranks.has(node.key)
    ? { ...node, parentKey, rank: ranks.get(node.key) as string }
    : node);
}

/** Adds a topic as the last subtopic. A folded parent opens, or the new topic would not be seen. */
export function addChild(nodes: readonly MindmapNode[], parentKey: string, name = ''): AddedNode {
  const node = createNode(parentKey, name);
  const opened = patchNode(nodes, parentKey, { collapsed: false });
  return { nodes: placeAt([...opened, node], node.key, parentKey, Number.MAX_SAFE_INTEGER), key: node.key };
}

/** Adds a topic right after the given one. The central topic has no siblings and gets a subtopic instead. */
export function addSibling(nodes: readonly MindmapNode[], key: string, name = ''): AddedNode {
  const current = nodeByKey(nodes, key);
  if (!current || current.parentKey === '') return addChild(nodes, key, name);
  const index = childrenOf(nodes, current.parentKey).findIndex(node => node.key === key) + 1;
  const node = createNode(current.parentKey, name);
  return { nodes: placeAt([...nodes, node], node.key, current.parentKey, index), key: node.key };
}

/** Deletes a topic with everything below it. The central topic stays. */
export function deleteNode(nodes: readonly MindmapNode[], key: string): MindmapNode[] {
  const node = nodeByKey(nodes, key);
  if (!node || node.parentKey === '') return [...nodes];
  const gone = descendantKeys(nodes, key).add(key);
  return nodes.filter(candidate => !gone.has(candidate.key));
}

/** May the topic (with its branch) move below `parentKey`? Not the centre, and not into its own branch. */
export function canMove(nodes: readonly MindmapNode[], key: string, parentKey: string): boolean {
  const node = nodeByKey(nodes, key);
  return !!node && node.parentKey !== '' && key !== parentKey
    && !!nodeByKey(nodes, parentKey) && !descendantKeys(nodes, key).has(parentKey);
}

/**
 * Moves a topic with its branch. A folded new parent opens, or the topic would vanish.
 * @param index the position among the subtopics of the new parent, counted without the moved topic
 */
export function moveNode(nodes: readonly MindmapNode[], key: string, parentKey: string, index: number): MindmapNode[] {
  if (!canMove(nodes, key, parentKey)) return [...nodes];
  return placeAt(patchNode(nodes, parentKey, { collapsed: false }), key, parentKey, index);
}

/** Folds or unfolds a topic. Without subtopics there is nothing to fold, and the central topic stays open. */
export function toggleCollapsed(nodes: readonly MindmapNode[], key: string): MindmapNode[] {
  const node = nodeByKey(nodes, key);
  if (!node?.parentKey || childrenOf(nodes, key).length === 0) return [...nodes];
  return patchNode(nodes, key, { collapsed: !node.collapsed });
}

/** Where the selection goes when a topic is deleted: the next sibling, else the previous one, else the parent. */
export function selectionAfterDelete(nodes: readonly MindmapNode[], key: string): string {
  const node = nodeByKey(nodes, key);
  if (!node) return '';
  const siblings = childrenOf(nodes, node.parentKey);
  const index = siblings.findIndex(sibling => sibling.key === key);
  return (siblings[index + 1] ?? siblings[index - 1])?.key ?? node.parentKey;
}

/** The topic to select when `key` may be folded away: itself, else the topic it is folded into; '' when it is gone. */
export function shownKey(nodes: readonly MindmapNode[], key: string): string {
  const byKey = new Map(nodes.map(node => [node.key, node]));
  let shown = byKey.has(key) ? key : '';
  let parent = byKey.get(byKey.get(key)?.parentKey ?? '');
  while (parent) {
    if (parent.collapsed) shown = parent.key;
    parent = byKey.get(parent.parentKey);
  }
  return shown;
}
