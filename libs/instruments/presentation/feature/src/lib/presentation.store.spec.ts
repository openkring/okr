import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ModalController } from '@ionic/angular';
import { of, Subject } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// the section picker and the modals are irrelevant here; keep their (large) import graphs out of the test
vi.mock('@okr/cms-section-feature', () => ({ SectionSelectModal: class SectionSelectModal {} }));
vi.mock('./presentation-edit.modal', () => ({ PresentationEditModal: class PresentationEditModal {} }));
vi.mock('./presentation-item-edit.modal', () => ({ PresentationItemEditModal: class PresentationItemEditModal {} }));
vi.mock('./presentation-stop-edit.modal', () => ({ PresentationStopEditModal: class PresentationStopEditModal {} }));

import { FILE_SOURCE_PICKER } from '@okr/shared-config';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { PresentationModel, PresentationStop, PresentationStopKind, Roles, UserModel } from '@okr/shared-models';
import { AlertService } from '@okr/shared-util-angular';

import { PresentationService } from '@okr/instruments-presentation-data-access';
import { createItem, createStop } from '@okr/instruments-presentation-util';

import { PresentationStore } from './presentation.store';

const user = (roles: Roles): UserModel => Object.assign(new UserModel('scs'), { okey: 'u1', personKey: 'p1', roles });
const contentAdmin = user({ registered: true, contentAdmin: true });
const member = user({ registered: true });

/** The resource takes up a streamed value asynchronously (its first value resolves a promise). */
const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve));

const stop = (kind: PresentationStopKind, itemKey = ''): PresentationStop => createStop(kind, itemKey);

function withItems(keys: string[], stops: PresentationStop[] = []): PresentationModel {
  return Object.assign(new PresentationModel('scs'), {
    okey: 'p1',
    name: 'Jahresbericht',
    items: keys.map((key, i) => ({ ...createItem('text', 0, 0, i), key })),
    stops,
  });
}

async function makeStore(currentUser: UserModel = contentAdmin) {
  const stream = new Subject<PresentationModel | undefined>();
  const service = {
    read: vi.fn(() => stream.asObservable()),
    list: vi.fn(() => of([] as PresentationModel[])),
    create: vi.fn().mockResolvedValue('new'),
    update: vi.fn().mockResolvedValue('p1'),
    delete: vi.fn().mockResolvedValue(undefined),
  };
  const dismiss = { data: undefined as unknown, role: 'cancel' };
  const modal = { present: vi.fn().mockResolvedValue(undefined), onDidDismiss: vi.fn(async () => dismiss), onWillDismiss: vi.fn(async () => dismiss) };
  const modalController = { create: vi.fn().mockResolvedValue(modal) };
  const userSignal = signal<UserModel | undefined>(currentUser);
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      PresentationStore,
      { provide: AppStore, useValue: { tenantId: signal('scs'), currentUser: userSignal } },
      { provide: ModalController, useValue: modalController },
      { provide: AlertService, useValue: { confirm: vi.fn().mockResolvedValue(true) } },
      { provide: PresentationService, useValue: service },
      { provide: FILE_SOURCE_PICKER, useValue: { pick: vi.fn(), pickFiles: vi.fn() } },
      { provide: I18nService, useValue: { translateAll: () => new Proxy({}, { get: (_t, key) => () => String(key) }) } },
    ],
  });
  const store = TestBed.inject(PresentationStore);
  store.setPresentationKey('p1');
  TestBed.tick();                                   // run the resource's load effect …
  await settle();                                   // … which subscribes to the stream asynchronously
  return { store, stream, service, dismiss, modal, modalController, userSignal };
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
    expect(ctx.service.update).toHaveBeenCalledWith(
      expect.objectContaining({
        stops: [expect.objectContaining({ itemKey: 'a' })],
        items: [expect.objectContaining({ key: 'a', x: 10, y: 20 })],
      }),
      expect.anything(),
    );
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
    const written = ctx.service.update.mock.calls[0][0] as PresentationModel;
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
    const written = ctx.service.update.mock.calls[0][0] as PresentationModel;
    expect(written.items.map(i => [i.key, i.text])).toEqual([['a', 'Hallo'], ['c', '']]);
  });

  it('editStop with role delete removes only that stop', async () => {
    const s1 = stop('overview');
    const s2 = stop('item', 'a');
    ctx.stream.next(withItems(['a'], [s1, s2]));
    await settle();
    ctx.dismiss.role = 'delete';
    await ctx.store.editStop(s1);
    expect((ctx.service.update.mock.calls[0][0] as PresentationModel).stops.map(s => s.key)).toEqual([s2.key]);
  });

  it('addStop takes the rect of a viewport stop', async () => {
    ctx.stream.next(withItems(['a']));
    await settle();
    await ctx.store.addStop('viewport', undefined, { x: 1, y: 2, w: 300, h: 200, rotation: 0 });
    expect((ctx.service.update.mock.calls[0][0] as PresentationModel).stops).toEqual([
      expect.objectContaining({ kind: 'viewport', x: 1, y: 2, w: 300, h: 200 }),
    ]);
  });

  it('moveStop reorders the path', async () => {
    const [s1, s2, s3] = [stop('overview'), stop('item', 'a'), stop('overview')];
    ctx.stream.next(withItems(['a'], [s1, s2, s3]));
    await settle();
    await ctx.store.moveStop(2, 0);
    expect((ctx.service.update.mock.calls[0][0] as PresentationModel).stops.map(s => s.key)).toEqual([s3.key, s1.key, s2.key]);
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
    expect(ctx.service.update).not.toHaveBeenCalled();
    expect(ctx.modalController.create).not.toHaveBeenCalled();
  });
});
