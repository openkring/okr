import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { EMPTY, NEVER, Observable, of, Subject } from 'rxjs';

import { MenuService } from '@okr/cms-menu-data-access';
import { AppStore, SelectedBooks } from '@okr/shared-feature';
import { readOfflineSnapshot, writeOfflineSnapshot } from '@okr/shared-util-core';

import { MenuItemsStore } from './menu-items.store';

const SNAPSHOT = 'menu.scs';
const menu = (label: string) => [{ name: 'main_scs', label, menuItems: [] }];

function makeStore(menuService: { list: () => Observable<unknown[]>; listOnce: () => Promise<unknown[]> }, user: unknown = { okey: 'u1' }) {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      { provide: MenuService, useValue: { clearListCache: vi.fn(), ...menuService } },
      { provide: AppStore, useValue: { currentUser: signal(user), tenantId: signal('scs'), appConfig: signal({}) } },
      { provide: SelectedBooks, useValue: { current: signal('') } },
      { provide: Router, useValue: { url: '/', events: EMPTY } },
    ],
  });
  const store = TestBed.inject(MenuItemsStore);
  TestBed.tick();
  return store;
}

async function pass(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  TestBed.tick();
  await vi.advanceTimersByTimeAsync(0);
}

const label = (store: MenuItemsStore) => store.menuItems()?.[0]?.label;

describe('MenuItemsStore: a start without a first snapshot', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    localStorage.clear();
  });
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('keeps trying after the listener and the one-shot read both failed', async () => {
    let reachable = false;
    const store = makeStore({
      list: () => reachable ? of(menu('live')) : NEVER,
      listOnce: () => Promise.resolve([]),   // getDataOnce reports every failure as []
    });
    await pass(8_000);
    expect(store.menuItems() ?? []).toEqual([]);
    expect(store.isLoading()).toBe(true);    // the spinner, not «Missing: main_scs»

    reachable = true;
    await pass(5_000);
    expect(label(store)).toBe('live');
    expect(store.isLoading()).toBe(false);
  });

  it('shows the last menu of this device while the server does not answer, then the live one', async () => {
    writeOfflineSnapshot(SNAPSHOT, menu('snapshot'));
    let reachable = false;
    const store = makeStore({ list: () => reachable ? of(menu('live')) : NEVER, listOnce: () => new Promise(() => undefined) });
    await pass(8_000);
    expect(label(store)).toBe('snapshot');

    reachable = true;
    await pass(8_000 + 5_000);
    expect(label(store)).toBe('live');
  });

  it('stays live after the one-shot read answered, and remembers its result', async () => {
    const live = new Subject<unknown[]>();
    const list = vi.fn().mockReturnValueOnce(NEVER).mockReturnValue(live);
    const store = makeStore({ list, listOnce: () => Promise.resolve(menu('once')) });
    await pass(8_000);
    expect(label(store)).toBe('once');
    expect(readOfflineSnapshot(SNAPSHOT)).toEqual(menu('once'));

    live.next([]);                            // the empty cache of a new listener is not an answer
    await pass(0);
    expect(label(store)).toBe('once');
    live.next(menu('live'));
    await pass(0);
    expect(label(store)).toBe('live');
  });

  it('does not take the empty cache of an unconnected listener for the menu', async () => {
    writeOfflineSnapshot(SNAPSHOT, menu('snapshot'));
    const live = new Subject<unknown[]>();
    const store = makeStore({ list: () => live, listOnce: () => new Promise(() => undefined) });
    live.next([]);
    await pass(8_000);
    expect(label(store)).toBe('snapshot');
  });

  it('an empty list is «loading» for a signed-in user only', async () => {
    const empty = { list: () => of([]), listOnce: () => Promise.resolve([]) };
    const signedIn = makeStore(empty);
    await pass(0);
    expect(signedIn.isLoading()).toBe(true);
    const signedOut = makeStore(empty, null);
    await pass(0);
    expect(signedOut.isLoading()).toBe(false);
  });
});
