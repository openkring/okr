import { Injector } from '@angular/core';
import { LoadingController, ModalController } from '@ionic/angular';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { callable } = vi.hoisted(() => ({ callable: vi.fn() }));
vi.mock('firebase/functions', () => ({ getFunctions: vi.fn(), httpsCallable: () => callable }));
vi.mock('@okr/shared-config', () => ({ activeFirebaseApp: vi.fn() }));
vi.mock('@okr/activity-data-access', () => ({ ActivityService: class {} }));
vi.mock('@okr/avatar-data-access', () => ({ AvatarService: class {} }));
vi.mock('@okr/shared-data-access', () => ({ FirestoreService: class {} }));
vi.mock('@okr/shared-feature', () => ({ AiConsentService: class {} }));
vi.mock('@okr/shared-i18n', () => ({ I18nService: class {}, withoutAiI18nKey: (aiAllowed: boolean) => (aiAllowed ? 'off' : 'notAllowed') }));
vi.mock('@okr/shared-util-angular', () => ({ AlertService: class {} }));
vi.mock('./web-extract-save.service', () => ({ WebExtractSaveService: class {} }));
vi.mock('./web-extract-review.modal', () => ({ WebExtractReviewModal: class {} }));

import { ActivityService } from '@okr/activity-data-access';
import { AvatarService } from '@okr/avatar-data-access';
import { FirestoreService } from '@okr/shared-data-access';
import { AiConsentService } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { AddressModel, OrgModel } from '@okr/shared-models';
import { AlertService } from '@okr/shared-util-angular';
import { ExtractWebAddressResponse } from '@okr/web-extract-util';

import { WebExtractSaveService } from './web-extract-save.service';
import { WebExtractService } from './web-extract.service';

const EXTRACTION: ExtractWebAddressResponse = {
  sourceUrl: 'https://verein.example', movedTo: '', date: '19110101', addresses: [], summary: '', imageUrls: [],
  work: [], memberships: [], relatives: [], persons: [], personsCut: 0,
  imageSignatures: { a: 'sig-a', b: 'sig-b' },
};

describe('WebExtractService', () => {
  const address = Object.assign(new AddressModel('test'), { okey: 'web1', addressChannel: 'web', url: 'https://verein.example', parentKey: 'org.verein' });
  const org = Object.assign(new OrgModel('test'), { okey: 'verein', name: 'Verein' });
  const alerts = { confirm: vi.fn() };
  const saver = { save: vi.fn() };
  const modal = { present: vi.fn(), onWillDismiss: vi.fn() };
  const modals = { create: vi.fn(async (_options: { componentProps: Record<string, unknown> }) => modal) };
  const loading = { present: vi.fn(), dismiss: vi.fn() };
  const firestore = { getDataOnceStrict: vi.fn() };
  const consent = { ensure: vi.fn() };
  let service: WebExtractService;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    callable.mockResolvedValue({ data: EXTRACTION });
    consent.ensure.mockResolvedValue(true);
    firestore.getDataOnceStrict.mockImplementation(async (collection: string) => (collection === 'orgs' ? [org] : []));
    const texts = (keys: Record<string, string>) => Object.fromEntries(Object.keys(keys).map((k) => [k, () => `${k} {count}`]));
    service = Injector.create({
      providers: [
        { provide: WebExtractService, useClass: WebExtractService, deps: [] },
        { provide: AiConsentService, useValue: consent },
        { provide: FirestoreService, useValue: firestore }, { provide: AvatarService, useValue: { read: () => of(undefined) } },
        { provide: ActivityService, useValue: { log: vi.fn(), duringBulkImport: (work: () => unknown) => work() } },
        { provide: WebExtractSaveService, useValue: saver }, { provide: AlertService, useValue: alerts },
        { provide: ModalController, useValue: modals }, { provide: LoadingController, useValue: { create: async () => loading } },
        { provide: I18nService, useValue: { translate: (key: string) => of(key), translateOnce: async (key: string) => key, translateAll: texts } },
      ],
    }).get(WebExtractService);
  });

  it('asks for the AI consent before the website is read and tells the review what was answered', async () => {
    modal.onWillDismiss.mockResolvedValue({ role: 'cancel', data: undefined });
    consent.ensure.mockImplementation(async () => { expect(callable).not.toHaveBeenCalled(); return false; });
    await service.run(address, 'test', undefined);
    expect(consent.ensure).toHaveBeenCalledTimes(1);
    expect(modals.create.mock.calls[0][0].componentProps).toMatchObject({ aiAllowed: false });
  });

  it('saves nothing when the review is cancelled', async () => {
    modal.onWillDismiss.mockResolvedValue({ role: 'cancel', data: undefined });
    await service.run(address, 'test', undefined);
    expect(modals.create).toHaveBeenCalledTimes(1);
    expect(saver.save).not.toHaveBeenCalled();
  });

  it('saves the review the user confirmed and reports what failed', async () => {
    const confirmed = { fields: [], hints: [], relations: [], persons: [], personsCut: 0 };
    modal.onWillDismiss.mockResolvedValue({ role: 'confirm', data: confirmed });
    saver.save.mockResolvedValue({ saved: 2, failures: ['Verein: Logo'], change: { notes: 'neu' } });
    expect(await service.run(address, 'test', undefined)).toEqual({ notes: 'neu' });
    expect(saver.save.mock.calls[0][0]).toMatchObject({ review: confirmed, subject: { kind: 'org', key: 'verein' }, tenantId: 'test' });
    expect(alerts.confirm.mock.calls[0][0]).toMatch(/result_saved 2 .*Verein: Logo/);
  });

  it('shows the message for the reason the function names', async () => {
    callable.mockRejectedValue({ details: { reason: 'gone' } });
    await service.run(address, 'test', undefined);
    expect(alerts.confirm.mock.calls[0][0]).toContain('error_gone');
    expect(modals.create).not.toHaveBeenCalled();
    expect(loading.dismiss).toHaveBeenCalled();
  });

  it('says so when the website holds nothing new', async () => {
    callable.mockResolvedValue({ data: { ...EXTRACTION, date: '' } });
    await service.run(address, 'test', undefined);
    expect(alerts.confirm.mock.calls[0][0]).toContain('empty');
  });

  it('opens no review when the stored data cannot be read', async () => {
    firestore.getDataOnceStrict.mockRejectedValue(new Error('permission-denied'));
    await service.run(address, 'test', undefined);
    expect(modals.create).not.toHaveBeenCalled();
    expect(alerts.confirm.mock.calls[0][0]).toContain('error_failed');
  });

  it('tries the next picture when one cannot be loaded, and loads each only once', async () => {
    modal.onWillDismiss.mockResolvedValue({ role: 'cancel' });
    await service.run(address, 'test', undefined);
    const { loadImage } = modals.create.mock.calls[0][0].componentProps as { loadImage: (urls: string[]) => Promise<File | undefined> };
    callable.mockReset().mockRejectedValueOnce(new Error('404')).mockResolvedValueOnce({ data: { mimeType: 'image/png', base64: btoa('x') } });
    expect((await loadImage(['a', 'b']))?.type).toBe('image/png');
    expect((await loadImage(['a', 'b']))?.type).toBe('image/png');
    expect(callable).toHaveBeenCalledTimes(2);
    expect(callable).toHaveBeenLastCalledWith({ addressKey: 'web1', imageUrl: 'b', signature: 'sig-b' });
  });

  it('says that nothing was saved when the run stops before the first entry', async () => {
    modal.onWillDismiss.mockResolvedValue({ role: 'confirm', data: {} });
    saver.save.mockRejectedValue(new Error('permission-denied'));
    expect(await service.run(address, 'test', undefined)).toEqual({});
    expect(alerts.confirm.mock.calls[0][0]).toContain('result_nothing');
  });
});
