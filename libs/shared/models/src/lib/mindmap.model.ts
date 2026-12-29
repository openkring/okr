import { DEFAULT_INDEX, DEFAULT_KEY, DEFAULT_NAME, DEFAULT_NOTES, DEFAULT_TAGS, DEFAULT_TENANTS } from '@okr/shared-constants';
import { AvatarInfo } from './avatar-info';
import { NamedModel, OkrModel, PersistedModel, SearchableModel, TaggedModel } from './base.model';

/**
 * One topic of a mindmap. Embedded in `MindmapModel.nodes` as a flat list: the tree follows from `parentKey`, the order
 * among siblings from `rank`. The position is never stored, it is computed on every change
 * (`layoutMindmap` in @okr/instruments-mindmap-util).
 */
export interface MindmapNode {
  key: string;         // local id, unique within the map
  parentKey: string;   // key of the parent topic; '' = the central topic (exactly one)
  rank: string;        // fractional rank among its siblings (see rankBetween)
  name: string;        // the text shown on the map
  color: string;       // fill of the box, hex; '' = plain text on a line
  url: string;         // a link that belongs to the topic; '' when unset
  note: string;        // longer text, only shown in the topic's dialog; '' when unset
  collapsed: boolean;  // the subtopics are folded away
}

/**
 * A mindmap: topics around a centre, placed automatically (spec 1.250). Seen and edited by the same rule as an
 * instrument board: author and content managers edit, `visibility` opens it for viewing.
 */
export class MindmapModel implements OkrModel, PersistedModel, NamedModel, SearchableModel, TaggedModel {
  public okey = DEFAULT_KEY;
  public tenants = DEFAULT_TENANTS;
  public isArchived = false;
  public name = DEFAULT_NAME;
  public index = DEFAULT_INDEX;
  public tags = DEFAULT_TAGS;
  public notes = DEFAULT_NOTES;

  public description = '';

  public author: AvatarInfo | undefined; // the person who created the map
  public visibility = '';                // the role that may view it, beyond the author and content managers

  public nodes: MindmapNode[] = [];

  constructor(tenantId: string) {
    this.tenants = [tenantId];
  }
}

export const MindmapCollection = 'mindmaps';
export const MindmapModelName = 'mindmap';
