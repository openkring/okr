import { MindmapNode } from '@okr/shared-models';

import { childrenByParent, descendantKeys, rootOf } from './mindmap.tree';

export interface NodeSize {
  w: number;
  h: number;
}

export interface MindmapRect extends NodeSize {
  x: number; // left edge; the central topic is centred on (0, 0)
  y: number; // top edge
}

export interface PlacedNode extends MindmapRect {
  key: string;
  node: MindmapNode;
  side: 'center' | 'left' | 'right';
  depth: number;       // 0 = central topic
  branch: number;      // position of the main branch, -1 for the central topic
  childCount: number;  // direct subtopics, shown or folded away
  hidden: number;      // topics folded away below this one
}

export interface MindmapEdge {
  key: string;     // key of the lower topic
  path: string;    // SVG path
  width: number;   // line width: thicker near the centre
  branch: number;
}

export interface MindmapLayout {
  nodes: PlacedNode[];
  edges: MindmapEdge[];
  bounds: MindmapRect;
}

/** Used until the browser has measured a topic, and as the least size, so an empty name can still be clicked. */
export const MIN_NODE_SIZE: NodeSize = { w: 48, h: 28 };

const GAP_X = 44;
const GAP_X_CENTER = 70;
const GAP_Y = 10;
const GAP_Y_MAIN = 26;
const EDGE_WIDTHS: readonly number[] = [5, 3];
const EDGE_WIDTH = 2;

/**
 * Places the topics of a map (a proper tree, see `normalizeNodes`). The main branches are split in their order: the first
 * ones go right, the rest left, cut where both sides are about equally high. Every branch has a horizontal band of its
 * own, so branches never overlap, and a topic sits in the middle of the band of its subtopics.
 */
export function layoutMindmap(nodes: readonly MindmapNode[], sizes: ReadonlyMap<string, NodeSize>): MindmapLayout {
  const root = rootOf(nodes);
  if (!root) return { nodes: [], edges: [], bounds: { x: 0, y: 0, w: 0, h: 0 } };

  const children = childrenByParent(nodes);
  const shownChildren = (node: MindmapNode): MindmapNode[] => node.collapsed ? [] : children.get(node.key) ?? [];
  const sizeOf = (key: string): NodeSize => {
    const size = sizes.get(key);
    return { w: Math.max(size?.w ?? 0, MIN_NODE_SIZE.w), h: Math.max(size?.h ?? 0, MIN_NODE_SIZE.h) };
  };

  // height of the band each branch needs
  const heights = new Map<string, number>();
  const stackHeight = (list: readonly MindmapNode[], gap: number): number =>
    list.reduce((sum, node) => sum + (heights.get(node.key) ?? 0), 0) + Math.max(0, list.length - 1) * gap;
  const measure = (node: MindmapNode): void => {
    const list = shownChildren(node);
    list.forEach(measure);
    heights.set(node.key, Math.max(sizeOf(node.key).h, stackHeight(list, GAP_Y)));
  };
  const mainNodes = shownChildren(root);
  mainNodes.forEach(measure);

  const placed: PlacedNode[] = [];
  const edges: MindmapEdge[] = [];
  const countBelow = (node: MindmapNode): number =>
    (children.get(node.key) ?? []).reduce((sum, child) => sum + 1 + countBelow(child), 0);
  const add = (node: MindmapNode, x: number, y: number, side: PlacedNode['side'], depth: number, branch: number): PlacedNode => {
    const place: PlacedNode = {
      key: node.key, node, x, y, ...sizeOf(node.key), side, depth, branch,
      childCount: children.get(node.key)?.length ?? 0,
      hidden: node.collapsed ? countBelow(node) : 0,
    };
    placed.push(place);
    return place;
  };

  const placeStack = (parent: PlacedNode, list: readonly MindmapNode[], side: 'left' | 'right', firstBranch: number): void => {
    const isMain = parent.depth === 0;
    const gapY = isMain ? GAP_Y_MAIN : GAP_Y;
    const gapX = isMain ? GAP_X_CENTER : GAP_X;
    let top = parent.y + parent.h / 2 - stackHeight(list, gapY) / 2;
    list.forEach((node, i) => {
      const { w, h } = sizeOf(node.key);
      const band = heights.get(node.key) ?? h;
      const x = side === 'right' ? parent.x + parent.w + gapX : parent.x - gapX - w;
      const place = add(node, x, top + band / 2 - h / 2, side, parent.depth + 1, isMain ? firstBranch + i : parent.branch);
      edges.push({
        key: node.key, branch: place.branch, width: EDGE_WIDTHS[parent.depth] ?? EDGE_WIDTH, path: edgePath(parent, place),
      });
      placeStack(place, shownChildren(node), side, 0);
      top += band + gapY;
    });
  };

  const rootSize = sizeOf(root.key);
  const center = add(root, -rootSize.w / 2, -rootSize.h / 2, 'center', 0, -1);
  const cut = splitIndex(mainNodes.map(node => heights.get(node.key) ?? 0), GAP_Y_MAIN);
  placeStack(center, mainNodes.slice(0, cut), 'right', 0);
  placeStack(center, mainNodes.slice(cut), 'left', cut);

  return { nodes: placed, edges, bounds: boundsOf(placed) };
}

/** How many of the main branches go right so that both sides are closest in height; a tie favours the right. */
export function splitIndex(heights: readonly number[], gap: number): number {
  const height = (list: readonly number[]): number => list.reduce((sum, h) => sum + h, 0) + Math.max(0, list.length - 1) * gap;
  let best = 0;
  let bestDifference = Number.POSITIVE_INFINITY;
  for (let i = 0; i <= heights.length; i++) {
    const difference = Math.abs(height(heights.slice(0, i)) - height(heights.slice(i)));
    if (difference <= bestDifference) {
      best = i;
      bestDifference = difference;
    }
  }
  return best;
}

function boundsOf(rects: readonly MindmapRect[]): MindmapRect {
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const rect of rects) {
    left = Math.min(left, rect.x);
    top = Math.min(top, rect.y);
    right = Math.max(right, rect.x + rect.w);
    bottom = Math.max(bottom, rect.y + rect.h);
  }
  return { x: left, y: top, w: right - left, h: bottom - top };
}

/** The central topic and coloured topics are boxes, the line meets their middle. The others stand on their line. */
function isBox(place: PlacedNode): boolean {
  return place.depth === 0 || place.node.color !== '';
}

/** A smooth curve between two topics; below a topic without colour it goes on as the line its text stands on. */
function edgePath(parent: PlacedNode, child: PlacedNode): string {
  const isRight = child.side === 'right';
  const anchorY = (place: PlacedNode): number => isBox(place) ? place.y + place.h / 2 : place.y + place.h;
  const x1 = isRight ? parent.x + parent.w : parent.x;
  const x2 = isRight ? child.x : child.x + child.w;
  const y1 = anchorY(parent);
  const y2 = anchorY(child);
  const middle = (x1 + x2) / 2;
  const line = isBox(child) ? '' : ` H ${round(isRight ? child.x + child.w : child.x)}`;
  return `M ${round(x1)} ${round(y1)} C ${round(middle)} ${round(y1)} ${round(middle)} ${round(y2)} ${round(x2)} ${round(y2)}${line}`;
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

/*-------------------------- finding the way --------------------------------*/

export type MindmapDirection = 'up' | 'down' | 'left' | 'right';

/** The topic an arrow key leads to: towards the centre, outwards, or up and down within the same level and side. */
export function neighbourKey(layout: MindmapLayout, key: string, direction: MindmapDirection): string | undefined {
  const current = layout.nodes.find(place => place.key === key);
  if (!current) return undefined;
  if (direction === 'up' || direction === 'down') {
    const column = layout.nodes
      .filter(place => place.side === current.side && place.depth === current.depth)
      .sort((a, b) => a.y - b.y);
    return column[column.findIndex(place => place.key === key) + (direction === 'up' ? -1 : 1)]?.key;
  }
  if (current.side !== 'center' && current.side !== direction) return current.node.parentKey;
  const outer = layout.nodes.filter(place => place.node.parentKey === key && place.side === direction);
  const middle = current.y + current.h / 2;
  const distance = (place: PlacedNode): number => Math.abs(place.y + place.h / 2 - middle);
  return outer.length === 0 ? undefined : outer.reduce((best, place) => distance(place) < distance(best) ? place : best).key;
}

/*-------------------------- drag and drop --------------------------------*/

export interface MindmapDropTarget {
  parentKey: string;
  index: number;       // position among the subtopics of the parent, counted without the dragged topic
  overKey: string;     // the topic under the pointer
  place: 'inside' | 'before' | 'after';
}

/** How far around a topic a drop still counts. */
const DROP_MARGIN = 20;

/**
 * Where a dragged topic would land: on the middle of a topic = its last subtopic, on its upper or lower edge (or just
 * outside) = before or after it. Its own branch is no target.
 */
export function dropTargetAt(layout: MindmapLayout, draggedKey: string, x: number, y: number): MindmapDropTarget | undefined {
  const all = layout.nodes.map(place => place.node);
  const own = descendantKeys(all, draggedKey).add(draggedKey);
  let over: PlacedNode | undefined;
  let nearest = DROP_MARGIN;
  for (const place of layout.nodes) {
    if (own.has(place.key)) continue;
    const dx = Math.max(place.x - x, 0, x - (place.x + place.w));
    const dy = Math.max(place.y - y, 0, y - (place.y + place.h));
    const distance = Math.hypot(dx, dy);
    if (distance < nearest || (distance === 0 && !over)) {
      over = place;
      nearest = distance;
    }
  }
  if (!over) return undefined;

  const relative = (y - over.y) / over.h;
  if (over.depth === 0 || (relative >= 0.25 && relative <= 0.75)) {
    const count = over.childCount - (layout.nodes.some(p => p.key === draggedKey && p.node.parentKey === over.key) ? 1 : 0);
    return { parentKey: over.key, index: count, overKey: over.key, place: 'inside' };
  }
  const siblings = (childrenByParent(all).get(over.node.parentKey) ?? []).filter(node => node.key !== draggedKey);
  const index = siblings.findIndex(node => node.key === over.key);
  const isBefore = relative < 0.25;
  return { parentKey: over.node.parentKey, index: isBefore ? index : index + 1, overKey: over.key, place: isBefore ? 'before' : 'after' };
}
