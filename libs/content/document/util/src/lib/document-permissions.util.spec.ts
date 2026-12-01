import { describe, expect, it } from 'vitest';
import { DocumentModel, FolderModel, UserModel } from '@okr/shared-models';
import {
  canAddToFolder, canArchiveDocument, canDeleteDocument, canDeleteDocumentDirectly, canEditDocument, canMoveDocument,
  canRemoveFromFolder, canSaveNewVersion, canUploadToFolder, isDocumentAuthor, mayUploadIntoFolder
} from './document-permissions.util';

function user(roles: Record<string, boolean>, personKey = 'p1'): UserModel {
  return { roles, personKey } as unknown as UserModel;
}
const member = () => user({ registered: true });
const openFolder = { membersMayUpload: true } as FolderModel;
const closedFolder = { membersMayUpload: false } as FolderModel;
const ownDoc = { authorKey: 'p1' } as DocumentModel;
const foreignDoc = { authorKey: 'p2' } as DocumentModel;

describe('canUploadToFolder', () => {
  it('always allows manager roles and group-admins', () => {
    expect(canUploadToFolder(closedFolder, user({ contentAdmin: true }))).toBe(true);
    expect(canUploadToFolder(undefined, user({}), true)).toBe(true);
  });
  it('allows members only in an upload-enabled folder', () => {
    expect(canUploadToFolder(openFolder, member())).toBe(true);
    expect(canUploadToFolder(closedFolder, member())).toBe(false);
    expect(canUploadToFolder(undefined, member())).toBe(false); // no folder context (e.g. listId 'all')
  });
  it('denies legacy folders without the flag', () => {
    expect(canUploadToFolder({} as FolderModel, member())).toBe(false);
  });
});

describe('isDocumentAuthor', () => {
  it('matches authorKey against personKey', () => {
    expect(isDocumentAuthor(ownDoc, member())).toBe(true);
    expect(isDocumentAuthor(foreignDoc, member())).toBe(false);
    expect(isDocumentAuthor({} as DocumentModel, user({}, ''))).toBe(false);
  });
});

describe('canEditDocument', () => {
  it('allows managers on any doc', () => {
    expect(canEditDocument(foreignDoc, closedFolder, user({ privileged: true }))).toBe(true);
  });
  it('allows the author only inside an upload-enabled folder', () => {
    expect(canEditDocument(ownDoc, openFolder, member())).toBe(true);
    expect(canEditDocument(ownDoc, closedFolder, member())).toBe(false);
    expect(canEditDocument(foreignDoc, openFolder, member())).toBe(false);
  });
});

describe('canDeleteDocument', () => {
  it('allows admin and group-admin (moderation)', () => {
    expect(canDeleteDocument(foreignDoc, openFolder, user({ admin: true }))).toBe(true);
    expect(canDeleteDocument(foreignDoc, openFolder, member(), true)).toBe(true);
  });
  it('denies contentAdmin/privileged on foreign docs (delete stays narrow)', () => {
    expect(canDeleteDocument(foreignDoc, openFolder, user({ contentAdmin: true }))).toBe(false);
    expect(canDeleteDocument(foreignDoc, openFolder, user({ privileged: true }))).toBe(false);
  });
  it('allows the author on own uploads in an upload-enabled folder', () => {
    expect(canDeleteDocument(ownDoc, openFolder, member())).toBe(true);
    expect(canDeleteDocument(ownDoc, closedFolder, member())).toBe(false);
  });
});

describe('canDeleteDocumentDirectly', () => {
  const groupFolder = { okey: 'f1', ownerKey: 'p2' } as FolderModel;
  const docInGroupFolder = { authorKey: 'p2', folderKeys: ['f1'] } as DocumentModel;

  it('allows admin, the author, and the owner of the primary folder', () => {
    expect(canDeleteDocumentDirectly(docInGroupFolder, groupFolder, user({ admin: true }))).toBe(true);
    expect(canDeleteDocumentDirectly({ authorKey: 'p1', folderKeys: ['f1'] } as DocumentModel, groupFolder, user({}))).toBe(true);
    expect(canDeleteDocumentDirectly(docInGroupFolder, { okey: 'f1', ownerKey: 'p1' } as FolderModel, user({}))).toBe(true);
  });
  it('denies a group admin — firestore.rules cannot see group admin-ship', () => {
    // canDeleteDocument(..., isGroupAdmin=true) says yes for the same input; the gap is
    // exactly what routes the delete through the deleteGroupContent Cloud Function.
    expect(canDeleteDocument(docInGroupFolder, groupFolder, user({}), true)).toBe(true);
    expect(canDeleteDocumentDirectly(docInGroupFolder, groupFolder, user({}))).toBe(false);
  });
  it('only honours the FIRST folder key — the rules read folderKeys[0]', () => {
    const multi = { authorKey: 'p2', folderKeys: ['f0', 'f1'] } as DocumentModel;
    expect(canDeleteDocumentDirectly(multi, { okey: 'f1', ownerKey: 'p1' } as FolderModel, user({}))).toBe(false);
  });
  it('denies legacy documents and folders without keys', () => {
    expect(canDeleteDocumentDirectly({} as DocumentModel, {} as FolderModel, user({}))).toBe(false);
    expect(canDeleteDocumentDirectly(undefined, undefined, member())).toBe(false);
  });
});

// spec 1.190 §5.5–5.8 (macOS file sync): same scenarios as the firestore-rules-tests cases.
// The caller is a plain member p1; every doc is by colleague pC.
describe('member sync writes in upload folders (1.190)', () => {
  const fUp = { okey: 'fUp', membersMayUpload: true, ownerKey: 'pC' } as FolderModel;
  const fUp2 = { okey: 'fUp2', membersMayUpload: true, ownerKey: 'pC' } as FolderModel;
  const fUp3 = { okey: 'fUp3', membersMayUpload: true, ownerKey: 'pC' } as FolderModel;
  const fUp4 = { okey: 'fUp4', membersMayUpload: true, ownerKey: 'pC' } as FolderModel;
  const fNo = { okey: 'fNo', membersMayUpload: false, ownerKey: 'pC' } as FolderModel;
  const fOwn = { okey: 'fOwn', membersMayUpload: false, ownerKey: 'p1' } as FolderModel;
  const fRoom = { okey: 'fRoom', membersMayUpload: true, ownerKey: 'p1', learningRoom: true } as FolderModel;
  const doc = (folderKeys: string[], isArchived = false) => ({ authorKey: 'pC', folderKeys, isArchived } as DocumentModel);
  const dCol = doc(['fUp']);
  const dTwo = doc(['fUp', 'fUp2']);
  const dNo = doc(['fNo']);
  const dGone = doc(['fUp'], true);
  const contentAdmin = () => user({ contentAdmin: true });

  describe('mayUploadIntoFolder', () => {
    it('admits upload folders and folders the member owns', () => {
      expect(mayUploadIntoFolder(fUp, member())).toBe(true);
      expect(mayUploadIntoFolder(fOwn, member())).toBe(true);
    });
    it('refuses closed folders, learning rooms, a missing folder and a caller without personKey', () => {
      expect(mayUploadIntoFolder(fNo, member())).toBe(false);
      expect(mayUploadIntoFolder(fRoom, member())).toBe(false);
      expect(mayUploadIntoFolder(undefined, member())).toBe(false);
      expect(mayUploadIntoFolder(fUp, user({ registered: true }, ''))).toBe(false);
      expect(mayUploadIntoFolder(fUp, undefined)).toBe(false);
    });
  });

  describe('canSaveNewVersion', () => {
    it('lets a member save a new version of a colleague file in an upload folder', () => {
      expect(canSaveNewVersion(dCol, fUp, member())).toBe(true);
    });
    it('refuses a version in a closed folder', () => {
      expect(canSaveNewVersion(dNo, fNo, member())).toBe(false);
    });
    it('refuses a version whose prior is archived', () => {
      expect(canSaveNewVersion(dGone, fUp, member())).toBe(false);
    });
    it('refuses a version into a folder the prior is not in', () => {
      expect(canSaveNewVersion(dNo, fUp, member())).toBe(false);
    });
    it('refuses a version in a learning room', () => {
      expect(canSaveNewVersion(doc(['fRoom']), fRoom, member())).toBe(false);
    });
    it('always lets a content admin', () => {
      expect(canSaveNewVersion(dNo, fNo, contentAdmin())).toBe(true);
    });
  });

  describe('canArchiveDocument', () => {
    it('lets a member archive a file whose folders all admit uploads', () => {
      expect(canArchiveDocument(dCol, [fUp], member())).toBe(true);
      expect(canArchiveDocument(dTwo, [fUp, fUp2], member())).toBe(true);
      expect(canArchiveDocument(doc(['fUp', 'fUp2', 'fUp3']), [fUp, fUp2, fUp3], member())).toBe(true);
    });
    it('refuses when one folder is closed or not given', () => {
      expect(canArchiveDocument(dNo, [fNo], member())).toBe(false);
      expect(canArchiveDocument(doc(['fUp', 'fNo']), [fUp, fNo], member())).toBe(false);
      expect(canArchiveDocument(dTwo, [fUp], member())).toBe(false);
    });
    it('refuses more than three folders and a file without folder', () => {
      expect(canArchiveDocument(doc(['fUp', 'fUp2', 'fUp3', 'fUp4']), [fUp, fUp2, fUp3, fUp4], member())).toBe(false);
      expect(canArchiveDocument(doc([]), [], member())).toBe(false);
    });
    it('refuses a learning room and always lets a content admin', () => {
      expect(canArchiveDocument(doc(['fRoom']), [fRoom], member())).toBe(false);
      expect(canArchiveDocument(dNo, [], contentAdmin())).toBe(true);
    });
  });

  describe('canRemoveFromFolder', () => {
    it('lets a member take a file out of an upload folder it is in', () => {
      expect(canRemoveFromFolder(dTwo, fUp2, member())).toBe(true);
    });
    it('refuses to take a file out of its last folder', () => {
      expect(canRemoveFromFolder(dCol, fUp, member())).toBe(false);
    });
    it('refuses a closed folder, a folder the file is not in, and a learning room', () => {
      expect(canRemoveFromFolder(doc(['fUp', 'fNo']), fNo, member())).toBe(false);
      expect(canRemoveFromFolder(dCol, fUp2, member())).toBe(false);
      expect(canRemoveFromFolder(doc(['fUp', 'fRoom']), fRoom, member())).toBe(false);
    });
    it('always lets a content admin', () => {
      expect(canRemoveFromFolder(dNo, fNo, contentAdmin())).toBe(true);
    });
  });

  describe('canMoveDocument', () => {
    it('lets a member move a file between upload folders', () => {
      expect(canMoveDocument(dCol, fUp, fUp2, member())).toBe(true);
    });
    it('refuses a closed or learning-room target, a closed source and a target it is already in', () => {
      expect(canMoveDocument(dCol, fUp, fNo, member())).toBe(false);
      expect(canMoveDocument(dCol, fUp, fRoom, member())).toBe(false);
      expect(canMoveDocument(dNo, fNo, fUp, member())).toBe(false);
      expect(canMoveDocument(dTwo, fUp, fUp2, member())).toBe(false);
      expect(canMoveDocument(dCol, fUp2, fUp3, member())).toBe(false);
      expect(canMoveDocument(doc([]), undefined, fUp, member())).toBe(false);
    });
    it('always lets a content admin', () => {
      expect(canMoveDocument(dNo, fNo, fUp, contentAdmin())).toBe(true);
    });
  });

  // final review C1: a folder the member owns must not become a colleague's (first) folder
  describe('own folder takeover (C1)', () => {
    const mine = (folderKeys: string[], isArchived = false) => ({ authorKey: 'p1', folderKeys, isArchived } as DocumentModel);
    it('refuses to move or add a colleague file into a folder the member owns', () => {
      expect(canMoveDocument(dCol, fUp, fOwn, member())).toBe(false);
      expect(canAddToFolder(dCol, fOwn, member())).toBe(false);
    });
    it('refuses to restore a colleague file into a folder the member owns', () => {
      expect(canAddToFolder(dGone, fOwn, member(), [fUp])).toBe(false);
    });
    it('lets the author move, add and restore their own file into their own folder', () => {
      expect(canMoveDocument(mine(['fUp']), fUp, fOwn, member())).toBe(true);
      expect(canAddToFolder(mine(['fUp']), fOwn, member())).toBe(true);
      expect(canAddToFolder(mine(['fUp'], true), fOwn, member(), [fUp])).toBe(true);
    });
    it('refuses a removal that leaves the member\'s own folder or a learning room first', () => {
      expect(canRemoveFromFolder(doc(['fUp', 'fOwn']), fUp, member(), fOwn)).toBe(false);
      expect(canRemoveFromFolder(doc(['fUp', 'fRoom']), fUp, member(), fRoom)).toBe(false);
      expect(canRemoveFromFolder(mine(['fUp', 'fOwn']), fUp, member(), fOwn)).toBe(true);
    });
    it('needs the next first folder when the first folder is taken out', () => {
      expect(canRemoveFromFolder(dTwo, fUp, member(), fUp2)).toBe(true);
      expect(canRemoveFromFolder(dTwo, fUp, member())).toBe(false);
    });
    it('refuses a move that leaves the member\'s own folder first', () => {
      expect(canMoveDocument(doc(['fUp', 'fOwn']), fUp, fUp2, member(), fOwn)).toBe(false);
      expect(canMoveDocument(doc(['fUp', 'fUp2']), fUp, fUp3, member(), fUp2)).toBe(true);
      expect(canMoveDocument(doc(['fUp', 'fUp2']), fUp, fUp3, member())).toBe(false);
    });
  });

  describe('canAddToFolder', () => {
    it('lets a member add a file to another upload folder', () => {
      expect(canAddToFolder(dCol, fUp2, member())).toBe(true);
    });
    it('lets a member restore an archived file whose folders all admit uploads', () => {
      expect(canAddToFolder(dGone, fUp, member(), [fUp])).toBe(true);
      expect(canAddToFolder(dGone, fUp2, member(), [fUp])).toBe(true);
    });
    it('refuses a restore out of a closed folder or without the stored folders', () => {
      expect(canAddToFolder(doc(['fNo'], true), fUp, member(), [fNo])).toBe(false);
      expect(canAddToFolder(dGone, fUp, member())).toBe(false);
    });
    it('refuses a file without folder', () => {
      expect(canAddToFolder(doc([]), fUp, member())).toBe(false);
    });
    it('refuses a closed folder, a learning room and a folder the file is already in', () => {
      expect(canAddToFolder(dCol, fNo, member())).toBe(false);
      expect(canAddToFolder(dCol, fRoom, member())).toBe(false);
      expect(canAddToFolder(dCol, fUp, member())).toBe(false);
      expect(canAddToFolder(dGone, fNo, member())).toBe(false);
    });
    it('always lets a content admin', () => {
      expect(canAddToFolder(dCol, fNo, contentAdmin())).toBe(true);
    });
  });
});
