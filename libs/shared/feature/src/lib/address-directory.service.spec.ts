import { computed, Injector, runInInjectionContext } from '@angular/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AddressDirectoryModel, DbQuery } from '@okr/shared-models';

vi.mock('@okr/shared-data-access', () => ({ FirestoreService: class {} }));

import { FirestoreService } from '@okr/shared-data-access';
import { AddressDirectoryService, MAX_SINGLE_ENTRIES } from './address-directory.service';

const getDataOnceStrict = vi.fn();
/** the parentKeys a read asked for; undefined = the whole directory */
const askedFor = (call: number): string[] | undefined =>
  (getDataOnceStrict.mock.calls[call][1] as DbQuery[]).find(q => q.key === 'parentKey')?.value as string[] | undefined;
const entry = (parentKey: string, favEmail = `${parentKey}@x.ch`) => ({ parentKey, favEmail } as AddressDirectoryModel);
const keys = (n: number) => Array.from({ length: n }, (_, i) => `person.p${i}`);
const flush = () => new Promise(resolve => setTimeout(resolve));

function service(): AddressDirectoryService {
  const injector = Injector.create({ providers: [{ provide: FirestoreService, useValue: { getDataOnceStrict } }] });
  const directory = runInInjectionContext(injector, () => new AddressDirectoryService());
  directory.setOwner('u1', 'scs');
  return directory;
}

describe('AddressDirectoryService', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    getDataOnceStrict.mockReset();
    // the server: every asked entry exists, the whole directory holds 100
    getDataOnceStrict.mockImplementation(async (_: string, query: DbQuery[]) =>
      ((query.find(q => q.key === 'parentKey')?.value as string[] | undefined) ?? keys(100)).map(key => entry(key)));
  });
  afterEach(() => vi.restoreAllMocks());

  it('reads nothing until an entry is asked for', async () => {
    service();
    await flush();
    expect(getDataOnceStrict).not.toHaveBeenCalled();
  });

  it('a computed fills in by itself, with one read for all entries of the pass', async () => {
    const directory = service();
    const emails = computed(() => ['person.a', 'person.b', 'person.a'].map(key => directory.get(key)?.favEmail));
    expect(emails()).toEqual([undefined, undefined, undefined]);
    await flush();
    expect(emails()).toEqual(['person.a@x.ch', 'person.b@x.ch', 'person.a@x.ch']);
    expect(getDataOnceStrict).toHaveBeenCalledTimes(1);
    expect(askedFor(0)).toEqual(['person.a', 'person.b']);
  });

  it('load() resolves with the entries there, 15 keys per query', async () => {
    const directory = service();
    await directory.load(keys(20));
    expect(getDataOnceStrict).toHaveBeenCalledTimes(2);
    expect(directory.get('person.p19')?.favEmail).toBe('person.p19@x.ch');
  });

  it('load() waits for a read that is already running instead of reading twice', async () => {
    const directory = service();
    directory.get('person.a');
    await Promise.resolve();
    await directory.load(['person.a']);
    expect(directory.get('person.a')).toBeDefined();
    expect(getDataOnceStrict).toHaveBeenCalledTimes(1);
  });

  it('loads the whole directory once for many entries and for load() without keys', async () => {
    const directory = service();
    await Promise.all([directory.load(keys(MAX_SINGLE_ENTRIES + 1)), directory.load(), directory.load(['person.p99'])]);
    expect(getDataOnceStrict).toHaveBeenCalledTimes(1);
    expect(askedFor(0)).toBeUndefined();
    expect(directory.get('person.p99')).toBeDefined();
    directory.get('person.unknown');
    await flush();
    expect(getDataOnceStrict).toHaveBeenCalledTimes(1);
  });

  it('a single loaded or patched entry does not pass for the whole directory', async () => {
    const directory = service();
    directory.patch(entry('person.p1', 'new@x.ch'));
    await directory.load();
    expect(directory.get('person.p2')).toBeDefined();
  });

  it('does not ask again for an entry that does not exist', async () => {
    getDataOnceStrict.mockResolvedValue([]);
    const directory = service();
    await directory.load(['person.none']);
    directory.get('person.none');
    await flush();
    expect(getDataOnceStrict).toHaveBeenCalledTimes(1);
  });

  it('a failed read does not reject and is tried again by the next call', async () => {
    const directory = service();
    getDataOnceStrict.mockRejectedValueOnce(new Error('denied'));
    await directory.load(['person.a']);
    expect(getDataOnceStrict).toHaveBeenCalledTimes(1);
    getDataOnceStrict.mockRejectedValueOnce(new Error('denied'));
    await directory.load();
    await directory.load();
    expect(directory.get('person.p1')).toBeDefined();
    expect(getDataOnceStrict).toHaveBeenCalledTimes(3);
  });

  it('keeps an entry patched while a read was running', async () => {
    const directory = service();
    const all = directory.load();
    directory.patch(entry('person.p1', 'new@x.ch'));
    await all;
    expect(directory.get('person.p1')?.favEmail).toBe('new@x.ch');
  });

  it('drops everything on sign-out, also the answer still on its way, and reads again for the next user', async () => {
    const directory = service();
    const email = computed(() => directory.get('person.a')?.favEmail);
    await directory.load(['person.a']);
    expect(email()).toBe('person.a@x.ch');
    const late = directory.load(['person.b']);
    directory.setOwner('', 'scs');
    await late;
    expect(email()).toBeUndefined();
    await flush();
    expect(getDataOnceStrict).toHaveBeenCalledTimes(2);
    directory.setOwner('u2', 'scs');
    expect(email()).toBeUndefined();
    await flush();
    expect(email()).toBe('person.a@x.ch');
    expect(directory.get('person.b')).toBeUndefined();
  });

  it('the same user again keeps what is loaded', async () => {
    const directory = service();
    await directory.load(['person.a']);
    directory.setOwner('u1', 'scs');
    expect(directory.get('person.a')).toBeDefined();
  });

  it('asks again for what was missing offline once the network is back', async () => {
    const directory = service();
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    getDataOnceStrict.mockResolvedValueOnce([]);
    const email = computed(() => directory.get('person.p1')?.favEmail);
    await directory.load();
    expect(email()).toBeUndefined();
    onLine.mockReturnValue(true);
    globalThis.dispatchEvent(new Event('online'));
    expect(email()).toBeUndefined();
    await flush();
    expect(email()).toBe('person.p1@x.ch');
  });
});
