import { DocumentModel } from '@okr/shared-models';
import { prettyFormatDateTime } from '@okr/shared-util-core';

/** The facts the full-screen viewer shows behind a video's (i) button (structurally shared-ui's `VideoInfo`). */
export function toVideoInfo(doc: DocumentModel): {
  path: string; mimeType: string; size: number; created: string; modified: string; author: string;
} {
  return {
    path: doc.fullPath ?? '',
    mimeType: doc.mimeType ?? '',
    size: doc.size ?? 0,
    created: prettyFormatDateTime(doc.dateOfDocCreation),
    modified: prettyFormatDateTime(doc.dateOfDocLastUpdate),
    author: doc.authorName ?? '',
  };
}
