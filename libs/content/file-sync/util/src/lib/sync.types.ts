/** What a sync session mirrors: the folders of the member's groups, or the whole tenant tree. */
export type SyncScope = { kind: 'member'; groupKeys: string[] } | { kind: 'admin' };

/** One folder or file copy in the local tree below `<root>/<tenantId>`. */
export interface TreeEntry {
  /** POSIX path relative to `<root>/<tenantId>`, e.g. `Vorstand/Protokolle/2026-11.docx`. */
  relPath: string;
  kind: 'folder' | 'file';
  /** `FolderModel.okey` or `DocumentModel.okey` (the chain head). */
  okey: string;
  /** The folder this copy sits in (`''` at the tenant root). */
  folderKey: string;
}

/** A persisted local name choice, so a suffix like ` (2)` does not jump when a sibling disappears. */
export interface NameAssignment {
  okey: string;
  folderKey: string;
  name: string;
}
