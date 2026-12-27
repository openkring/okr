import { Injector } from '@angular/core';
import { BehaviorSubject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

vi.mock('firebase/firestore', () => ({ collection: vi.fn(), doc: vi.fn(), getDoc: vi.fn(), getDocs: vi.fn(), query: vi.fn(), orderBy: vi.fn(), updateDoc: vi.fn() }));
vi.mock('rxfire/firestore', () => ({ collectionData: vi.fn(), docData: vi.fn() }));
vi.mock('@okr/shared-data-access', () => ({ FirestoreService: class {} }));
vi.mock('@okr/shared-i18n', () => ({ I18nService: class {} }));

import { ENV } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { I18nService } from '@okr/shared-i18n';
import type { TemplateModel } from '@okr/shared-models';
import { TemplateListWithMeta, TemplateService } from './template.service';

const template = (name: string) => ({ okey: name, name, category: 'contract' }) as unknown as TemplateModel;

function setup(live: TemplateListWithMeta, answer: () => Promise<TemplateModel[]>) {
  const live$ = new BehaviorSubject(live);
  const injector = Injector.create({ providers: [
    { provide: TemplateService },
    { provide: ENV, useValue: { tenantId: 'test' } },
    { provide: I18nService, useValue: { translateAll: () => ({}) } },
    { provide: FirestoreService, useValue: { searchDataWithMeta: () => live$, getDataFromServerStrict: answer } },
  ] });
  const shown: string[] = [];
  injector.get(TemplateService).listAgainWithMeta().subscribe((list) =>
    shown.push(`${list.items.map((item) => item.name).join(',')}|${list.failed ? 'failed' : list.fromCache ? 'cache' : 'server'}`));
  return { live$, shown };
}

const failed: TemplateListWithMeta = { items: [], fromCache: false, failed: true };

describe('TemplateService.listAgainWithMeta', () => {
  it('asks the server instead of repeating the last failure', async () => {
    const { shown } = setup(failed, () => Promise.resolve([template('B'), template('A')]));
    expect(shown).toEqual([]);
    await vi.waitFor(() => expect(shown).toEqual(['A,B|server']));
  });
  it('keeps what the cache knows when the server cannot be asked, and takes what comes later', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { live$, shown } = setup({ items: [template('A')], fromCache: true, failed: false }, () => Promise.reject(new Error('offline')));
    await vi.waitFor(() => expect(shown).toEqual(['A|failed']));
    expect(log).toHaveBeenCalledWith(expect.stringContaining('TemplateService.listAgainWithMeta'), expect.any(Error));
    log.mockRestore();
    live$.next({ items: [template('A'), template('B')], fromCache: false, failed: false });
    expect(shown.at(-1)).toBe('A,B|server');
  });
});

describe('TemplateService.readPublished', () => {
  const service = (docs: Record<string, object | null>) => Injector.create({ providers: [
    { provide: TemplateService },
    { provide: ENV, useValue: { tenantId: 'test' } },
    { provide: I18nService, useValue: { translateAll: () => ({}) } },
    { provide: FirestoreService, useValue: { readObjectStrict: (path: string) => (path in docs ? Promise.resolve(docs[path]) : Promise.reject(new Error('offline'))) } },
  ] }).get(TemplateService);

  it('reads the template with its published version', async () => {
    expect(await service({ 'templates/t': { name: 'A', currentVersion: 2 }, 'templates/t/versions/2': { version: 2 } }).readPublished('t'))
      .toEqual({ template: { okey: 't', name: 'A', currentVersion: 2 }, version: { okey: '2', version: 2 } });
  });
  it('is undefined when the template or its version does not exist', async () => {
    expect(await service({ 'templates/t': null }).readPublished('t')).toBeUndefined();
    expect(await service({ 'templates/t': { currentVersion: 0 } }).readPublished('t')).toBeUndefined();
    expect(await service({ 'templates/t': { currentVersion: 2 }, 'templates/t/versions/2': null }).readPublished('t')).toBeUndefined();
    expect(await service({}).readPublished('')).toBeUndefined();
  });
  it('fails when the server cannot be asked', async () => {
    await expect(service({}).readPublished('t')).rejects.toThrow('offline');
  });
});
