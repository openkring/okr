import type { WebsiteModel, WebsiteNode } from '@okr/shared-models';
import { PLACEMENT_PATH_SEPARATOR, type PlacementParentOption } from '@okr/cms-menu-util';

export { pageKeysInTree, siteWarnings, websiteUrl } from '@okr/cms-website-render';
export type { WebsiteWarning, WebsiteWarningCode } from '@okr/cms-website-render';
/** Type-only (erased at build, so no handlebars in the app bundle); the render lib is the source of truth for the codes. */
export type { PublishProblem, PublishProblemCode } from '@okr/cms-website-render';

/** Applies `fn` to the sibling list of `parentId` (null = top level), returning a new tree. */
function withSiblings(nodes: WebsiteNode[], parentId: string | null, fn: (list: WebsiteNode[]) => WebsiteNode[]): WebsiteNode[] {
  if (parentId === null) return fn(nodes);
  return nodes.map((n) => {
    if (n.id === parentId) return { ...n, children: fn(n.children ?? []) };
    if (n.children?.length) return { ...n, children: withSiblings(n.children, parentId, fn) };
    return n;
  });
}

function removeNode(nodes: WebsiteNode[], id: string): WebsiteNode[] {
  return nodes
    .filter((n) => n.id !== id)
    .map((n) => (n.children?.length ? { ...n, children: removeNode(n.children, id) } : n));
}

export function findNode(nodes: WebsiteNode[], id: string): WebsiteNode | undefined {
  for (const n of nodes) {
    if (n.id === id) return n;
    const hit = n.children ? findNode(n.children, id) : undefined;
    if (hit) return hit;
  }
  return undefined;
}

export function findParentId(nodes: WebsiteNode[], id: string): string | null {
  const walk = (list: WebsiteNode[], parent: string | null): string | null | undefined => {
    for (const n of list) {
      if (n.id === id) return parent;
      const hit = n.children ? walk(n.children, n.id) : undefined;
      if (hit !== undefined) return hit;
    }
    return undefined;
  };
  return walk(nodes, null) ?? null;
}

export function insertNode(nodes: WebsiteNode[], parentId: string | null, node: WebsiteNode, index?: number): WebsiteNode[] {
  return withSiblings(nodes, parentId, (list) => {
    const at = index === undefined ? list.length : Math.max(0, Math.min(index, list.length));
    return [...list.slice(0, at), node, ...list.slice(at)];
  });
}

export function updateNode(nodes: WebsiteNode[], id: string, patch: Partial<WebsiteNode>): WebsiteNode[] {
  return nodes.map((n) => {
    if (n.id === id) return { ...n, ...patch };
    return n.children?.length ? { ...n, children: updateNode(n.children, id, patch) } : n;
  });
}

export function moveNode(nodes: WebsiteNode[], id: string, newParentId: string | null, index: number): WebsiteNode[] {
  const node = findNode(nodes, id);
  if (!node) return nodes;
  if (newParentId !== null) {
    if (newParentId === id || findNode(node.children ?? [], newParentId)) throw new Error('website.move.intoSelf');
    const target = findNode(nodes, newParentId);
    if (target?.type !== 'menu' || target.isArchived) throw new Error('website.move.notMenu');
  }
  return insertNode(removeNode(nodes, id), newParentId, node, index);
}

export function reorderSiblings(nodes: WebsiteNode[], parentId: string | null, from: number, to: number): WebsiteNode[] {
  return withSiblings(nodes, parentId, (list) => {
    if (from < 0 || from >= list.length) return list;
    const copy = [...list];
    const [moved] = copy.splice(from, 1);
    copy.splice(Math.max(0, Math.min(to, copy.length)), 0, moved);
    return copy;
  });
}

function archiveSubtree(n: WebsiteNode): WebsiteNode {
  return { ...n, isArchived: true, ...(n.children ? { children: n.children.map(archiveSubtree) } : {}) };
}

export function archiveNode(nodes: WebsiteNode[], id: string): WebsiteNode[] {
  return nodes.map((n) => {
    if (n.id === id) return archiveSubtree(n);
    return n.children?.length ? { ...n, children: archiveNode(n.children, id) } : n;
  });
}

/** Sets or clears `hidden` on one node (clearing removes the key: absent = shown). Immutable. */
export function setNodeHidden(nodes: WebsiteNode[], id: string, hidden: boolean): WebsiteNode[] {
  return nodes.map((n) => {
    if (n.id === id) {
      const { hidden: _drop, ...rest } = n;
      return hidden ? { ...rest, hidden: true } : rest;
    }
    return n.children?.length ? { ...n, children: setNodeHidden(n.children, id, hidden) } : n;
  });
}

export function slugify(name: string): string {
  return (name ?? '')
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function collect(nodes: WebsiteNode[], out: WebsiteNode[] = []): WebsiteNode[] {
  for (const n of nodes) {
    out.push(n);
    if (n.children) collect(n.children, out);
  }
  return out;
}

export function uniqueSlug(nodes: WebsiteNode[], base: string): string {
  const taken = new Set(collect(nodes).map((n) => n.slug).filter(Boolean));
  if (!taken.has(base)) return base;
  let i = 2;
  while (taken.has(`${base}-${i}`)) i++;
  return `${base}-${i}`;
}

/** A slug for a new page of `site`, derived from `name` and unique within its nav and footer. */
export function slugForSite(site: WebsiteModel, name: string): string {
  return uniqueSlug([...site.nav, ...site.footer], slugify(name) || 'seite');
}

/**
 * The website menus a new page can be appended to (spec 1.203 §5.5): the top level (`id` '') first,
 * then every non-archived `menu` node depth first, its path built from the menu labels.
 */
export function webParentOptions(nav: WebsiteNode[], topLabel: string): PlacementParentOption[] {
  const options: PlacementParentOption[] = [{ id: '', path: topLabel }];
  const walk = (nodes: WebsiteNode[], prefix: string): void => {
    for (const n of nodes) {
      if (n.type !== 'menu' || n.isArchived) continue;
      const path = prefix ? prefix + PLACEMENT_PATH_SEPARATOR + n.label : n.label;
      options.push({ id: n.id, path });
      walk(n.children ?? [], path);
    }
  };
  walk(nav, '');
  return options;
}

export function newNodeId(): string {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let id = '';
  for (let i = 0; i < 12; i++) id += chars[Math.floor(Math.random() * chars.length)];
  return id;
}
