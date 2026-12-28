import { beforeEach, describe, expect, it, vi } from 'vitest';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AlertController, ModalController, ToastController } from '@ionic/angular';
import { of } from 'rxjs';

import { FirestoreService } from '@okr/shared-data-access';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { DocumentModel } from '@okr/shared-models';
import { AppNavigationService, saveFile } from '@okr/shared-util-angular';
import { UploadService } from '@okr/avatar-data-access';
import { DocumentService, OfflineFolderService } from '@okr/content-document-data-access';
import { FolderService } from '@okr/content-folder-data-access';

import { DocumentStore } from './document.store';

vi.mock('@okr/shared-util-angular', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@okr/shared-util-angular')>()), saveFile: vi.fn(),
}));
vi.mock('./document-edit.modal', () => ({ DocumentEditModal: class DocumentEditModal {} }));

const doc = (okey: string, over: Partial<DocumentModel> = {}): DocumentModel =>
  Object.assign(new DocumentModel('scs'), { okey, title: okey, folderKeys: ['other'], ...over });

function makeStore() {
  const documentService = { updateFolderMembership: vi.fn().mockResolvedValue('ok'), read: vi.fn(() => of(undefined)) };
  const toast = { present: vi.fn().mockResolvedValue(undefined) };
  const toastController = { create: vi.fn().mockResolvedValue(toast) };
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      DocumentStore,
      { provide: AppStore, useValue: { tenantId: signal('scs'), currentUser: signal({ personKey: 'p1' }) } },
      { provide: FirestoreService, useValue: { searchData: vi.fn(() => of([])) } },
      { provide: AppNavigationService, useValue: {} },
      { provide: ModalController, useValue: {} },
      { provide: AlertController, useValue: {} },
      { provide: ToastController, useValue: toastController },
      { provide: DocumentService, useValue: documentService },
      { provide: FolderService, useValue: { list: vi.fn(() => of([])), listByParent: vi.fn(() => of([])), read: vi.fn(() => of(undefined)) } },
      { provide: UploadService, useValue: {} },
      { provide: OfflineFolderService, useValue: { enabled: () => false } },
      // every key resolves to its own name, so the skip message shows which template was used
      { provide: I18nService, useValue: { translateAll: () => new Proxy({}, { get: (_t, key) => () => `${String(key)}:{file}` }) } },
    ],
  });
  const store = TestBed.inject(DocumentStore);
  return { store, documentService, toastController };
}

describe('DocumentStore.linkDocuments', () => {
  let ctx: ReturnType<typeof makeStore>;
  beforeEach(() => {
    ctx = makeStore();
  });

  it('adds the current folder to a picked document, without uploading it again', async () => {
    ctx.store.setListId('f:f1');
    const picked = doc('a');
    await ctx.store.linkDocuments([picked]);
    expect(ctx.documentService.updateFolderMembership).toHaveBeenCalledWith(picked, { folderKeys: ['other', 'f1'] });
    expect(ctx.toastController.create).not.toHaveBeenCalled();
  });

  it('skips a document already in the folder and says so', async () => {
    ctx.store.setListId('f:f1');
    await ctx.store.linkDocuments([doc('a', { folderKeys: ['f1'] })]);
    expect(ctx.documentService.updateFolderMembership).not.toHaveBeenCalled();
    expect(ctx.toastController.create).toHaveBeenCalledWith(expect.objectContaining({ message: 'upload_skip_exists_one:a' }));
  });

  it('tries every document when one write is denied, reloads and reports the failure', async () => {
    ctx.store.setListId('f:f1');
    const reload = vi.spyOn(ctx.store.documentsResource, 'reload');
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    ctx.documentService.updateFolderMembership.mockRejectedValueOnce(new Error('permission-denied'));
    await ctx.store.linkDocuments([doc('a'), doc('b')]);
    expect(ctx.documentService.updateFolderMembership).toHaveBeenCalledTimes(2);
    expect(reload).toHaveBeenCalled();
    expect(ctx.toastController.create).toHaveBeenCalledWith(expect.objectContaining({ message: 'update_error:{file}' }));
    errorLog.mockRestore();
  });

  it('does nothing at the root, where a link adds no folder', async () => {
    ctx.store.setListId('d:all');
    await ctx.store.linkDocuments([doc('a')]);
    expect(ctx.documentService.updateFolderMembership).not.toHaveBeenCalled();
  });
});

describe('DocumentStore.download', () => {
  const file = doc('a', { url: 'https://x/a.pdf', fullPath: 'tenant/scs/document/a.pdf' });
  // braces: vitest runs a returned function as cleanup, and the mock is one
  beforeEach(() => { vi.mocked(saveFile).mockReset().mockResolvedValue(undefined); });

  it('saves the file under its name and opens no tab', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    await makeStore().store.download(file, false);
    expect(saveFile).toHaveBeenCalledWith('https://x/a.pdf', 'a.pdf');
    expect(open).not.toHaveBeenCalled();
    open.mockRestore();
  });

  it('tells the user when the file cannot be fetched', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.mocked(saveFile).mockRejectedValue(new Error('404'));
    const { store, toastController } = makeStore();
    await store.download(file, false);
    expect(toastController.create).toHaveBeenCalled();
    errorLog.mockRestore();
  });

  it('saves the file when a tapped document may not open a tab', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    await makeStore().store.openInTab(file);
    expect(saveFile).toHaveBeenCalledTimes(1);
    open.mockReturnValue({} as Window);
    await makeStore().store.openInTab(file);
    expect(saveFile).toHaveBeenCalledTimes(1);
    open.mockRestore();
  });
});
