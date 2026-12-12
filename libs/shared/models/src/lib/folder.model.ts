import { DEFAULT_INDEX, DEFAULT_KEY, DEFAULT_NAME, DEFAULT_NOTES, DEFAULT_TAGS, DEFAULT_TENANTS, DEFAULT_TITLE } from '@okr/shared-constants';
import { OkrModel, NamedModel, SearchableModel, TaggedModel } from './base.model';

/**
 * A Folder groups DocumentModels together.
 * Documents reference their folders via DocumentModel.folderKeys (array of FolderModel okeys).
 * Folders reference their parent folders via FolderModel.parents (array of FolderModel okeys),
 * enabling hierarchical nesting.
 *
 * GroupView implicitly creates a FolderModel with okey = groupKey when files are first accessed.
 */
export class FolderModel implements OkrModel, NamedModel, SearchableModel, TaggedModel {
  public okey = DEFAULT_KEY;
  public name = DEFAULT_NAME;
  public description = DEFAULT_NOTES;
  public title = DEFAULT_TITLE;
  public parents: string[] = [];  // FolderModel okeys — ancestor folders for hierarchy nesting
  public membersMayUpload = false; // opt-in: registered members may upload files into this folder and manage their own uploads
  // Set by contentAdmin/admin when a learning room is created; docs rules refuse author/owner edits of files whose first folder carries it.
  public learningRoom?: boolean;
  public ownerKey = DEFAULT_KEY;   // personKey of the creator — may edit/delete this folder (enforced in firestore.rules)
  // okey of a DocumentModel inside this folder, shown as the folder tile's background in an album.
  // Empty (the default, and the value every folder written before this field carried) falls back to
  // the first image found in the folder — the behaviour that was hardcoded before.
  public coverDocumentKey = DEFAULT_KEY;

  // Matrix room id whose CURRENT members may play this folder's videos (spec 1.82 §8). Set on all
  // three folders of a chat room album (root, year, videos) — the private Storage rule reads only
  // the upload path's own folder; signVideoUrls also walks `parents`, so a sub-folder a member adds
  // inherits it. Empty = no room audience (tenant-wide, like any album). Written by Cloud Functions.
  public matrixRoomId = '';
  // Display order among sibling folders (e.g. album tiles of a website): smaller first; absent = alphabetical, after the numbered ones.
  public sortOrder?: number;
  public tags = DEFAULT_TAGS;
  public tenants: string[] = DEFAULT_TENANTS;
  public isArchived = false;
  public index = DEFAULT_INDEX;

  constructor(tenantId: string) {
    this.tenants = [tenantId];
  }
}

export const FolderCollection = 'folders';
export const FolderModelName = 'folder';
