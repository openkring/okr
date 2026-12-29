import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { ModalController } from '@ionic/angular';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./mindmap-edit.modal', () => ({ MindmapEditModal: class MindmapEditModal {} }));
vi.mock('./mindmap-node-edit.modal', () => ({ MindmapNodeEditModal: class MindmapNodeEditModal {} }));

import { FirestoreService } from '@okr/shared-data-access';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { AvatarInfo, MindmapModel, MindmapNode, Roles, UserModel } from '@okr/shared-models';
import { AlertService, AppNavigationService } from '@okr/shared-util-angular';

import { MindmapService } from '@okr/instruments-mindmap-data-access';
import { createNode, MINDMAP_MAX_NODES } from '@okr/instruments-mindmap-util';

import { MindmapStore } from './mindmap.store';

const user = (personKey: string, roles: Roles): UserModel => Object.assign(new UserModel('scs'), { okey: 'u' + personKey, personKey, roles });
const author = user('pAuthor', { registered: true });
const reader = user('pReader', { registered: true });

const node = (key: string, parentKey: string, rank: string, patch: Partial<MindmapNode> = {}): MindmapNode =>
  ({ ...createNode(parentKey, key.toUpperCase()), key, rank, ...patch });
const NODES: MindmapNode[] = [node('r', '', ''), node('a', 'r', '0|a'), node('a1', 'a', '0|a'), node('b', 'r', '0|b')];

const mapWith = (nodes: MindmapNode[], okey = 'm1'): MindmapModel => Object.assign(new MindmapModel('scs'), {
  okey, name: 'Karte', nodes, author: { key: 'pAuthor' } as AvatarInfo, visibility: 'registered',
});

/** lets the resource take up a value and pending promises run */
const settle = async (): Promise<void> => { await vi.advanceTimersByTimeAsync(1); TestBed.tick(); await vi.advanceTimersByTimeAsync(1); };

async function makeStore(currentUser = author) {
  const user$ = signal(currentUser);
  const streams = new Map<string, Subject<MindmapModel | undefined>>();
  const streamOf = (key: string): Subject<MindmapModel | undefined> => {
    if (!streams.has(key)) streams.set(key, new Subject());
    return streams.get(key) as Subject<MindmapModel | undefined>;
  };
  const service = { read: vi.fn((key: string) => streamOf(key)), saveNodes: vi.fn(async (_map: MindmapModel): Promise<void> => undefined), create: vi.fn(), updateDetails: vi.fn(), delete: vi.fn() };
  const alertService = { confirm: vi.fn(async () => true), showToast: vi.fn(async () => undefined) };
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      MindmapStore,
      { provide: AppStore, useValue: { tenantId: signal('scs'), currentUser: user$ } },
      { provide: MindmapService, useValue: service },
      { provide: FirestoreService, useValue: { searchData: () => new Subject() } },
      { provide: ModalController, useValue: {} },
      { provide: AlertService, useValue: alertService },
      { provide: AppNavigationService, useValue: {} },
      { provide: Router, useValue: {} },
      { provide: I18nService, useValue: { translateAll: () => new Proxy({}, { get: (_t, key) => () => String(key) }) } },
    ],
  });
  const store = TestBed.inject(MindmapStore);
  const receive = async (map: MindmapModel): Promise<void> => { streamOf(map.okey).next(map); await settle(); };
  store.setMindmapKey('m1');
  TestBed.tick();
  await settle();
  await receive(mapWith(NODES));
  return { store, service, alertService, receive, user$ };
}

const nameOf = (nodes: readonly MindmapNode[], key: string): string | undefined => nodes.find(n => n.key === key)?.name;

describe('MindmapStore', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('shows the map and collects changes into one save', async () => {
    const { store, service } = await makeStore();
    expect(store.nodes().map(n => n.key)).toEqual(['r', 'a', 'a1', 'b']);
    store.rename('a', 'eins');
    store.rename('a', 'zwei');
    expect(service.saveNodes).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1100);
    expect(service.saveNodes).toHaveBeenCalledTimes(1);
    expect(nameOf(service.saveNodes.mock.calls[0][0].nodes, 'a')).toBe('zwei');
  });

  it('keeps the undo steps when its own save comes back', async () => {
    const { store, service, receive } = await makeStore();
    store.rename('a', 'neu');
    await vi.advanceTimersByTimeAsync(1100);
    // the database answers with the fields in another order
    const echo = service.saveNodes.mock.calls[0][0].nodes.map(n => Object.fromEntries(Object.entries(n).reverse()) as unknown as MindmapNode);
    await receive(mapWith(echo));
    expect(store.canUndo()).toBe(true);
    store.undo();
    expect(nameOf(store.nodes(), 'a')).toBe('A');
  });

  it('takes over a change of somebody else and starts the undo steps over', async () => {
    const { store, receive } = await makeStore();
    store.rename('a', 'neu');
    await vi.advanceTimersByTimeAsync(1100);
    store.select('b');
    await receive(mapWith(NODES.filter(n => n.key !== 'b')));
    expect(store.nodes()).toHaveLength(3);
    expect(store.canUndo()).toBe(false);
    expect(store.selectedKey()).toBe('');
  });

  it('never lets a remote change overwrite an unsaved edit', async () => {
    const { store, service, receive } = await makeStore();
    store.rename('a', 'meins');
    await receive(mapWith([...NODES.slice(0, 3), node('b', 'r', '0|b', { name: 'fremd' })]));
    expect(nameOf(store.nodes(), 'a')).toBe('meins');
    await vi.advanceTimersByTimeAsync(1100);
    expect(nameOf(service.saveNodes.mock.calls[0][0].nodes, 'a')).toBe('meins');
  });

  it('takes over what arrived while a save was running', async () => {
    const { store, service, receive } = await makeStore();
    let done: () => void = () => undefined;
    service.saveNodes.mockReturnValueOnce(new Promise<void>(resolve => { done = resolve; }));
    store.rename('a', 'meins');
    await vi.advanceTimersByTimeAsync(1100);
    await receive(mapWith([...NODES, node('c', 'r', '0|c')]));
    expect(store.nodes()).toHaveLength(4);
    done();
    await settle();
    expect(store.nodes()).toHaveLength(5);
  });

  it('saves at once on flush, and the old map when another one opens', async () => {
    const { store, service, receive } = await makeStore();
    store.rename('a', 'eins');
    await store.flush();
    expect(service.saveNodes).toHaveBeenCalledTimes(1);

    service.saveNodes.mockReturnValueOnce(new Promise<void>(() => undefined)); // no network: never settles
    store.rename('a', 'zwei');
    store.setMindmapKey('m2');
    expect(service.saveNodes.mock.calls[1][0].okey).toBe('m1');
    TestBed.tick();
    await settle();
    await receive(mapWith([node('x', '', '')], 'm2'));
    expect(store.nodes().map(n => n.key)).toEqual(['x']);
  });

  it('saves what is still waiting when the page closes', async () => {
    const { store, service } = await makeStore();
    store.rename('a', 'zuletzt');
    TestBed.resetTestingModule(); // destroys the store and its resource
    expect(service.saveNodes).toHaveBeenCalledTimes(1);
    expect(nameOf(service.saveNodes.mock.calls[0][0].nodes, 'a')).toBe('zuletzt');
  });

  it('keeps the map on screen when the user document changes', async () => {
    const { store, service, user$ } = await makeStore();
    store.rename('a', 'neu');
    user$.set(user('pAuthor', { registered: true }));
    TestBed.tick();
    expect(store.mindmap()?.okey).toBe('m1');
    expect(service.read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1100);
    expect(service.saveNodes).toHaveBeenCalledTimes(1);
  });

  it('tries a failed save of the old map again, never with the topics of the next one', async () => {
    const { store, service, alertService, receive } = await makeStore();
    service.saveNodes.mockRejectedValueOnce(new Error('denied'));
    store.rename('a', 'eins');
    store.setMindmapKey('m2');
    TestBed.tick();
    await settle();
    await receive(mapWith([node('x', '', '')], 'm2'));
    await vi.advanceTimersByTimeAsync(5000);
    expect(alertService.showToast).toHaveBeenCalledTimes(1);
    expect(service.saveNodes).toHaveBeenCalledTimes(2);
    expect(service.saveNodes.mock.calls[1][0].okey).toBe('m1');
    expect(nameOf(service.saveNodes.mock.calls[1][0].nodes, 'a')).toBe('eins');
  });

  it('never folds the central topic', async () => {
    const { store } = await makeStore();
    store.select('r');
    store.toggle();
    expect(store.nodes()[0].collapsed).toBe(false);
    expect(store.canUndo()).toBe(false);
  });

  it('lets a reader fold for themself, and nothing else', async () => {
    const { store, service } = await makeStore(reader);
    store.select('a');
    store.toggle();
    expect(store.nodes().find(n => n.key === 'a')?.collapsed).toBe(true);
    store.rename('a', 'nein');
    expect(store.addNode('child')).toBe('');
    await store.deleteTopic('b');
    await vi.advanceTimersByTimeAsync(1100);
    expect(store.nodes()).toHaveLength(4);
    expect(nameOf(store.nodes(), 'a')).toBe('A');
    expect(service.saveNodes).not.toHaveBeenCalled();
  });

  it('asks before it deletes a branch, not for a single topic, and never deletes the centre', async () => {
    const { store, alertService } = await makeStore();
    await store.deleteTopic('b');
    expect(alertService.confirm).not.toHaveBeenCalled();
    alertService.confirm.mockResolvedValueOnce(false);
    await store.deleteTopic('a');
    expect(store.nodes()).toHaveLength(3);
    await store.deleteTopic('a');
    await store.deleteTopic('r');
    expect(store.nodes().map(n => n.key)).toEqual(['r']);
    expect(store.selectedKey()).toBe('r');
  });

  it('ignores a move to the same place', async () => {
    const { store } = await makeStore();
    store.move('a', 'r', 0);
    expect(store.canUndo()).toBe(false);
    store.move('b', 'r', 0);
    expect(store.canUndo()).toBe(true);
  });

  it('refuses a topic beyond the limit and says so', async () => {
    const { store, alertService, receive } = await makeStore();
    await receive(mapWith([node('r', '', ''), ...Array.from({ length: MINDMAP_MAX_NODES - 1 }, (_, i) => node('n' + i, 'r', '0|' + String(i).padStart(5, '0')))]));
    store.select('r');
    expect(store.addNode('child')).toBe('');
    expect(alertService.showToast).toHaveBeenCalledTimes(1);
    expect(store.nodes()).toHaveLength(MINDMAP_MAX_NODES);
    await store.deleteTopic('n1');
    expect(store.nodes()).toHaveLength(MINDMAP_MAX_NODES - 1);
  });
});
