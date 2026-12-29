import { CategoryListModel, MindmapModel } from '@okr/shared-models';
import { addIndexElement, defaultItemName, isType } from '@okr/shared-util-core';

import { createNode, rootOf } from './mindmap.tree';

/** More topics than this would be slow to draw and hard to read. */
export const MINDMAP_MAX_NODES = 1000;
/** A Firestore document holds 1 MiB; the rest is room for the field names it counts too. */
export const MINDMAP_MAX_BYTES = 900_000;
/** Only the first bytes of an indexed text are searchable anyway, so the index must not double the document. */
const MAX_INDEX_LENGTH = 2000;

export function isMindmap(mindmap: unknown, tenantId: string): mindmap is MindmapModel {
  return isType(mindmap, new MindmapModel(tenantId));
}

/** A new map with its central topic, which carries the name of the map. */
export function createMindmap(tenantId: string, name = ''): MindmapModel {
  const mindmap = new MindmapModel(tenantId);
  mindmap.name = name;
  mindmap.nodes = [createNode('', name)];
  return mindmap;
}

/** Build the search index for a mindmap from its name and the names of its topics. */
export function getMindmapIndex(mindmap: MindmapModel): string {
  let index = addIndexElement('', 'n', mindmap.name);
  const topics = mindmap.nodes.map(node => node.name).filter(name => name.length > 0).join(' ').slice(0, MAX_INDEX_LENGTH);
  if (topics.length > 0) index = addIndexElement(index, 'tp', topics);
  return index;
}

/** Human-readable explanation of the index structure (for GUI info boxes). */
export function getMindmapIndexInfo(): string {
  return 'n:name, tp:topicNames';
}

/** Whether the map can be stored. Checked before saving, so a change is refused with a message instead of being lost. */
export function mindmapFits(mindmap: Pick<MindmapModel, 'nodes'>): 'ok' | 'tooMany' | 'tooBig' {
  if (mindmap.nodes.length > MINDMAP_MAX_NODES) return 'tooMany';
  return new TextEncoder().encode(JSON.stringify(mindmap)).length > MINDMAP_MAX_BYTES ? 'tooBig' : 'ok';
}

/** A new map before its first save: the central topic takes over the name typed in the form. */
export function nameRoot(mindmap: MindmapModel): MindmapModel {
  const root = rootOf(mindmap.nodes);
  if (!root || root.name !== '') return mindmap;
  return { ...mindmap, nodes: mindmap.nodes.map(node => node.key === root.key ? { ...node, name: mindmap.name } : node) };
}

/** Whether other people may view the map. */
export function isMindmapShared(mindmap: MindmapModel | undefined): boolean {
  return !!mindmap?.visibility;
}

/**
 * Open the map for viewing, or close it again. Opening starts with 'registered' (every member) when the user may give
 * it, else with the first offered role. Closing stores '': an update merges, a dropped field would stay.
 */
export function shareMindmap(mindmap: MindmapModel, share: boolean, viewRoles: CategoryListModel | undefined): MindmapModel {
  if (share === isMindmapShared(mindmap)) return mindmap;
  return { ...mindmap, visibility: share ? defaultItemName(viewRoles, 'registered') : '' };
}
