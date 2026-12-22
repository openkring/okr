import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ModalController } from '@ionic/angular';
import { Subject } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// the section picker and the modals are irrelevant here; keep their (large) import graphs out of the test
vi.mock('@okr/cms-section-feature', () => ({ SectionSelectModal: class SectionSelectModal {} }));
vi.mock('./presentation-edit.modal', () => ({ PresentationEditModal: class PresentationEditModal {} }));
vi.mock('./presentation-item-edit.modal', () => ({ PresentationItemEditModal: class PresentationItemEditModal {} }));
vi.mock('./presentation-stop-edit.modal', () => ({ PresentationStopEditModal: class PresentationStopEditModal {} }));

import { FILE_SOURCE_PICKER } from '@okr/shared-config';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { DocumentModel, PresentationModel, PresentationStop, PresentationStopKind, Roles, UserModel } from '@okr/shared-models';
import { AlertService } from '@okr/shared-util-angular';

import { PresentationService } from '@okr/instruments-presentation-data-access';
import { createItem, createStop } from '@okr/instruments-presentation-util';

import { isVideoDocument, PresentationStore } from './presentation.store';

const user = (roles: Roles): UserModel => Object.assign(new UserModel('scs'), { okey: 'u1', personKey: 'p1', roles });
const contentAdmin = user({ registered: true, contentAdmin: true });
const member = user({ registered: true });

/** The resource takes up a streamed value asynchronously (its first value resolves a promise). */
const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve));

const docWith = (okey: string, mimeType: string, fullPath: string): DocumentModel =>
  Object.assign(new DocumentModel('scs'), { okey, mimeType, fullPath, url: 'https://files/' + fullPath, title: okey });

const stop = (kind: PresentationStopKind, itemKey = ''): PresentationStop => createStop(kind, itemKey);

function withItems(keys: string[], stops: PresentationStop[] = []): PresentationModel {
  return Object.assign(new PresentationModel('scs'), {
    okey: 'p1',
    name: 'Jahresbericht',
    items: keys.map((key, i) => ({ ...createItem('text', 0, 0, i), key })),
    stops,
  });
}

async function makeStore(currentUser: UserModel = contentAdmin, presentationKey = 'p1') {
  const stream = new Subject<PresentationModel | undefined>();
  const listStream = new Subject<PresentationModel[]>();
  const service = {
    read: vi.fn(() => stream.asObservable()),
    list: vi.fn(() => listStream.asObservable()),
    create: vi.fn().mockResolvedValue('new'),
    update: vi.fn().mockResolvedValue('p1'),
    updateCanvas: vi.fn().mockResolvedValue('p1'),
    delete: vi.fn().mockResolvedValue(undefined),
  };
  const dismiss = { data: undefined as unknown, role: 'cancel' };
  const modal = { present: vi.fn().mockResolvedValue(undefined), onDidDismiss: vi.fn(async () => dismiss), onWillDismiss: vi.fn(async () => dismiss) };
  const modalController = { create: vi.fn().mockResolvedValue(modal) };
  const userSignal = signal<UserModel | undefined>(currentUser);
  const alertService = { confirm: vi.fn().mockResolvedValue(true), showToast: vi.fn().mockResolvedValue(undefined) };
  const picker = { pick: vi.fn().mockResolvedValue({ kind: 'none' }), pickFiles: vi.fn() };
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      PresentationStore,
      { provide: AppStore, useValue: { tenantId: signal('scs'), currentUser: userSignal } },
      { provide: ModalController, useValue: modalController },
      { provide: AlertService, useValue: alertService },
      { provide: PresentationService, useValue: service },
      { provide: FILE_SOURCE_PICKER, useValue: picker },
      { provide: I18nService, useValue: { translateAll: () => new Proxy({}, { get: (_t, key) => () => String(key) }) } },
    ],
  });
  const store = TestBed.inject(PresentationStore);
  if (presentationKey) store.setPresentationKey(presentationKey);
  TestBed.tick();                                   // run the resource's load effect …
  await settle();                                   // … which subscribes to the stream asynchronously
  return { store, stream, listStream, service, dismiss, modal, modalController, userSignal, alertService, picker };
}

describe('PresentationStore', () => {
  let ctx: Awaited<ReturnType<typeof makeStore>>;
  beforeEach(async () => {
    ctx = await makeStore();
  });

  it('moveItem writes onto the latest streamed presentation', async () => {
    ctx.stream.next(withItems(['a']));                         // first version
    await settle();
    ctx.stream.next(withItems(['a'], [stop('item', 'a')]));    // someone added a stop meanwhile
    await settle();
    await ctx.store.moveItem('a', 10, 20);
    expect(ctx.service.updateCanvas).toHaveBeenCalledWith(
      expect.objectContaining({
        stops: [expect.objectContaining({ itemKey: 'a' })],
        items: [expect.objectContaining({ key: 'a', x: 10, y: 20 })],
      }),
    );
  });

  it('canvas edits are quiet: updateCanvas gets the model only (no user, no message) and update is not used', async () => {
    ctx.stream.next(withItems(['a']));
    await settle();
    await ctx.store.moveItem('a', 1, 2);
    await ctx.store.resizeItem('a', 50, 60);
    await ctx.store.addStop('overview');
    expect(ctx.service.updateCanvas).toHaveBeenCalledTimes(3);
    for (const call of ctx.service.updateCanvas.mock.calls) expect(call).toHaveLength(1);
    expect(ctx.service.update).not.toHaveBeenCalled();
  });

  it('editMeta of an existing presentation stays loud: update with the current user', async () => {
    ctx.stream.next(withItems(['a']));
    await settle();
    ctx.dismiss.role = 'confirm';
    ctx.dismiss.data = ctx.store.presentation();
    await ctx.store.editMeta(ctx.store.presentation() as PresentationModel);
    expect(ctx.service.update).toHaveBeenCalledWith(expect.anything(), contentAdmin);
    expect(ctx.service.updateCanvas).not.toHaveBeenCalled();
  });

  it('add opens the meta modal with the current user as author', async () => {
    await ctx.store.add();
    const props = ctx.modalController.create.mock.calls[0][0].componentProps as { presentation: PresentationModel };
    expect(props.presentation.author?.key).toBe('p1');
  });

  it('moveItem leaves the streamed value untouched (writes a copy)', async () => {
    const streamed = withItems(['a']);
    ctx.stream.next(streamed);
    await settle();
    await ctx.store.moveItem('a', 10, 20);
    expect(streamed.items[0].x).toBe(0);
  });

  it('editItem with role delete removes the item and its stops', async () => {
    ctx.stream.next(withItems(['a', 'b'], [stop('item', 'a'), stop('item', 'b'), stop('overview')]));
    await settle();
    ctx.dismiss.role = 'delete';
    await ctx.store.editItem(ctx.store.presentation()?.items[0] ?? createItem('text', 0, 0, 0));
    const written = ctx.service.updateCanvas.mock.calls[0][0] as PresentationModel;
    expect(written.items.map(i => i.key)).toEqual(['b']);
    expect(written.stops.map(s => s.kind === 'item' ? s.itemKey : s.kind)).toEqual(['b', 'overview']);
  });

  it('editItem with role confirm writes the edited item onto the latest version', async () => {
    ctx.stream.next(withItems(['a']));
    await settle();
    const edited = { ...(ctx.store.presentation()?.items[0] ?? createItem('text', 0, 0, 0)), text: 'Hallo' };
    ctx.modal.onDidDismiss.mockImplementationOnce(async () => {
      ctx.stream.next(withItems(['a', 'c']));                  // another editor adds an item while the modal is open
      await settle();
      return { data: edited, role: 'confirm' };
    });
    await ctx.store.editItem(edited);
    const written = ctx.service.updateCanvas.mock.calls[0][0] as PresentationModel;
    expect(written.items.map(i => [i.key, i.text])).toEqual([['a', 'Hallo'], ['c', '']]);
  });

  it('editStop with role delete removes only that stop', async () => {
    const s1 = stop('overview');
    const s2 = stop('item', 'a');
    ctx.stream.next(withItems(['a'], [s1, s2]));
    await settle();
    ctx.dismiss.role = 'delete';
    await ctx.store.editStop(s1);
    expect((ctx.service.updateCanvas.mock.calls[0][0] as PresentationModel).stops.map(s => s.key)).toEqual([s2.key]);
  });

  it('addStop takes the rect of a viewport stop', async () => {
    ctx.stream.next(withItems(['a']));
    await settle();
    await ctx.store.addStop('viewport', undefined, { x: 1, y: 2, w: 300, h: 200, rotation: 0 });
    expect((ctx.service.updateCanvas.mock.calls[0][0] as PresentationModel).stops).toEqual([
      expect.objectContaining({ kind: 'viewport', x: 1, y: 2, w: 300, h: 200 }),
    ]);
  });

  it('moveStop reorders the path', async () => {
    const [s1, s2, s3] = [stop('overview'), stop('item', 'a'), stop('overview')];
    ctx.stream.next(withItems(['a'], [s1, s2, s3]));
    await settle();
    await ctx.store.moveStop(2, 0);
    expect((ctx.service.updateCanvas.mock.calls[0][0] as PresentationModel).stops.map(s => s.key)).toEqual([s3.key, s1.key, s2.key]);
  });

  it('canEdit is false for a registered member and true for contentAdmin', () => {
    expect(ctx.store.canEdit()).toBe(true);
    ctx.userSignal.set(member);
    expect(ctx.store.canEdit()).toBe(false);
  });

  it('a registered member writes nothing', async () => {
    ctx.userSignal.set(member);
    ctx.stream.next(withItems(['a']));
    await settle();
    await ctx.store.moveItem('a', 10, 20);
    await ctx.store.add();
    expect(ctx.service.updateCanvas).not.toHaveBeenCalled();
    expect(ctx.modalController.create).not.toHaveBeenCalled();
  });

  it('editItem with role delete writes nothing when the deletion is not confirmed', async () => {
    ctx.stream.next(withItems(['a'], [stop('item', 'a')]));
    await settle();
    ctx.dismiss.role = 'delete';
    ctx.alertService.confirm.mockResolvedValueOnce(false);
    await ctx.store.editItem(ctx.store.presentation()?.items[0] ?? createItem('text', 0, 0, 0));
    expect(ctx.alertService.confirm).toHaveBeenCalledWith('deleteItem_confirm', true);
    expect(ctx.service.updateCanvas).not.toHaveBeenCalled();
  });

  it('editStop with role delete writes nothing when the deletion is not confirmed', async () => {
    const s1 = stop('overview');
    ctx.stream.next(withItems(['a'], [s1]));
    await settle();
    ctx.dismiss.role = 'delete';
    ctx.alertService.confirm.mockResolvedValueOnce(false);
    await ctx.store.editStop(s1);
    expect(ctx.alertService.confirm).toHaveBeenCalledWith('deleteStop_confirm', true);
    expect(ctx.service.updateCanvas).not.toHaveBeenCalled();
  });

  describe('addContent picks stored media only', () => {
    beforeEach(async () => {
      ctx.stream.next(withItems([]));
      await settle();
    });
    const written = (): PresentationModel => ctx.service.updateCanvas.mock.calls[0][0] as PresentationModel;

    it('places an image with its storage path as url', async () => {
      ctx.picker.pick.mockResolvedValueOnce({ kind: 'images', images: [{ url: 'tenant/scs/album/a.jpg' }] });
      await ctx.store.addContent('image', 10, 20);
      expect(ctx.picker.pick).toHaveBeenCalledWith(expect.objectContaining({ preset: 'image', sources: ['storage'], multiple: false }));
      expect(written().items).toEqual([expect.objectContaining({ kind: 'image', url: 'tenant/scs/album/a.jpg', x: 10, y: 20 })]);
    });

    it('places a document with its key, url and title', async () => {
      ctx.picker.pick.mockResolvedValueOnce({ kind: 'documents', documents: [docWith('d1', 'application/pdf', 'docs/a.pdf')] });
      await ctx.store.addContent('document', 0, 0);
      expect(ctx.picker.pick).toHaveBeenCalledWith(expect.objectContaining({ preset: 'document', sources: ['storage'] }));
      expect(written().items).toEqual([expect.objectContaining({ kind: 'document', refKey: 'd1', url: 'https://files/docs/a.pdf', text: 'd1' })]);
    });

    it('places a video picked as a stored video document', async () => {
      ctx.picker.pick.mockResolvedValueOnce({ kind: 'documents', documents: [docWith('v1', 'video/mp4', 'docs/talk.mp4')] });
      await ctx.store.addContent('video', 0, 0);
      expect(ctx.picker.pick).toHaveBeenCalledWith(expect.objectContaining({ preset: 'document', sources: ['storage'], multiple: false }));
      expect(written().items).toEqual([expect.objectContaining({ kind: 'video', refKey: 'v1' })]);
    });

    it('rejects a document that is not a video, with a toast', async () => {
      ctx.picker.pick.mockResolvedValueOnce({ kind: 'documents', documents: [docWith('d1', 'application/pdf', 'docs/a.pdf')] });
      await ctx.store.addContent('video', 0, 0);
      expect(ctx.alertService.showToast).toHaveBeenCalledWith('pickNoVideo');
      expect(ctx.service.updateCanvas).not.toHaveBeenCalled();
    });

    it('tells the user when a device upload comes back instead of a stored file', async () => {
      ctx.picker.pick.mockResolvedValueOnce({ kind: 'files', files: [new File(['x'], 'a.jpg')] });
      await ctx.store.addContent('image', 0, 0);
      expect(ctx.alertService.showToast).toHaveBeenCalledWith('pickNotStored');
      expect(ctx.service.updateCanvas).not.toHaveBeenCalled();
    });

    it('tells the user when the pick came back empty, but not when it was cancelled', async () => {
      ctx.picker.pick.mockResolvedValueOnce({ kind: 'images', images: [] });
      await ctx.store.addContent('image', 0, 0);
      expect(ctx.alertService.showToast).toHaveBeenCalledWith('pickEmpty');
      ctx.alertService.showToast.mockClear();
      await ctx.store.addContent('image', 0, 0); // default mock: { kind: 'none' }
      expect(ctx.alertService.showToast).not.toHaveBeenCalled();
      expect(ctx.service.updateCanvas).not.toHaveBeenCalled();
    });
  });

  it('isVideoDocument accepts video mime types and .mp4/.mov files', () => {
    expect(isVideoDocument({ mimeType: 'video/webm', fullPath: 'a.webm' })).toBe(true);
    expect(isVideoDocument({ mimeType: '', fullPath: 'docs/A.MOV' })).toBe(true);
    expect(isVideoDocument({ mimeType: 'application/pdf', fullPath: 'docs/a.pdf' })).toBe(false);
  });
});

describe('PresentationStore.editMeta from the list (no presentation key)', () => {
  it('merges the edited settings onto the newest listed version', async () => {
    const ctx = await makeStore(contentAdmin, '');
    ctx.listStream.next([withItems(['a'])]);
    await settle();
    const opened = ctx.store.presentations()[0];
    ctx.modal.onDidDismiss.mockImplementationOnce(async () => {
      ctx.listStream.next([withItems(['a', 'b'], [stop('item', 'b')])]); // the canvas changed meanwhile
      await settle();
      return { data: Object.assign(new PresentationModel('scs'), opened, { name: 'Neuer Name' }), role: 'confirm' };
    });
    await ctx.store.editMeta(opened);
    const written = ctx.service.update.mock.calls[0][0] as PresentationModel;
    expect(written.name).toBe('Neuer Name');
    expect(written.items.map(i => i.key)).toEqual(['a', 'b']);
    expect(written.stops).toEqual([expect.objectContaining({ itemKey: 'b' })]);
  });
});
