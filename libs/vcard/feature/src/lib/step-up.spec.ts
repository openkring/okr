// What the exports do with the answers of the step-up (spec 1.228, Plan F). Nothing is rendered.
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ModalController } from '@ionic/angular';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ callable: vi.fn(), download: vi.fn() }));
vi.mock('firebase/functions', () => ({ getFunctions: vi.fn(), httpsCallable: () => h.callable }));
vi.mock('@okr/shared-config', () => ({ activeFirebaseApp: vi.fn() }));
vi.mock('@okr/auth-feature', () => ({ StepUpRunner: class StepUpRunner {} }));
vi.mock('@okr/avatar-data-access', () => ({ AvatarService: class AvatarService {} }));
vi.mock('@okr/shared-data-access', () => ({ FirestoreService: class FirestoreService {} }));
vi.mock('@okr/shared-i18n', () => ({ I18nService: class I18nService {} }));
vi.mock('@okr/shared-pipes', () => ({ SvgIconPipe: class {} }));
vi.mock('@okr/shared-ui', () => ({ Header: class {} }));
vi.mock('@okr/shared-util-angular', () => ({ AlertService: class AlertService {}, copyToClipboardDeferred: vi.fn() }));
vi.mock('./download.util', () => ({ downloadVcfResponse: h.download }));
vi.mock('./vcard-export-scope.modal', () => ({ VcardExportScopeModal: class {} }));

import { StepUpRunner } from '@okr/auth-feature';
import { AvatarService } from '@okr/avatar-data-access';
import { FirestoreService } from '@okr/shared-data-access';
import { I18nService } from '@okr/shared-i18n';
import { AlertService } from '@okr/shared-util-angular';
import type { ContactsDavStatus } from '@okr/vcard-util';
import { ContactsDavModal } from './contacts-dav.modal';
import { ContactsDavService } from './contacts-dav.service';
import { VcardExportService } from './vcard-export.service';

const run = vi.fn();
const alert = { error: vi.fn(), showToast: vi.fn(), confirm: vi.fn() };
const create = vi.fn();
const STATUS: ContactsDavStatus = { serverUrl: 's', username: 'u', hasToken: true, rebuildInterval: 'daily' };

beforeEach(() => {
  for (const mock of [h.callable, h.download, create, alert.error, alert.showToast]) mock.mockReset();
  alert.confirm.mockReset().mockResolvedValue(true);
  run.mockReset().mockImplementation((call: () => Promise<unknown>) => call());
  const i18n = new Proxy({}, { get: (_t, key) => () => String(key) });
  TestBed.configureTestingModule({ providers: [
    { provide: StepUpRunner, useValue: { run } },
    { provide: AlertService, useValue: alert },
    { provide: I18nService, useValue: { translateAll: () => i18n } },
    { provide: ModalController, useValue: { create } },
    { provide: AvatarService, useValue: {} }, { provide: FirestoreService, useValue: {} },
  ] });
});

describe('VcardExportService', () => {
  const exportOne = () => TestBed.inject(VcardExportService).exportSingle({ okey: 'p1', displayName: 'Anna' }, 'person', { registered: true }, 'scs');

  it('downloads the answer and says so', async () => {
    h.callable.mockResolvedValue({ data: { filename: 'a.vcf' } });
    await exportOne();
    expect(h.download).toHaveBeenCalledWith({ filename: 'a.vcf' });
    expect(alert.showToast).toHaveBeenCalledTimes(1);
  });

  it('a cancelled confirmation downloads nothing and shows no message', async () => {
    run.mockResolvedValue(undefined);
    await exportOne();
    expect(h.download).not.toHaveBeenCalled();
    expect(alert.showToast).not.toHaveBeenCalled();
    expect(alert.error).not.toHaveBeenCalled();
  });
});

describe('the CardDAV password', () => {
  type Modal = { mint: () => Promise<void>; status: () => ContactsDavStatus; token: () => string | undefined; busy: () => boolean };
  const openModal = (): Modal => {
    const modal = TestBed.runInInjectionContext(() => new ContactsDavModal());
    Object.assign(modal, { tenantId: signal('scs'), initial: signal(STATUS) });
    (modal as unknown as { status: { set: (s: ContactsDavStatus) => void } }).status.set(STATUS);
    return modal as unknown as Modal;
  };

  it('is shown once it was created', async () => {
    h.callable.mockResolvedValue({ data: { ...STATUS, token: 'new' } });
    const modal = openModal();
    await modal.mint();
    expect(modal.token()).toBe('new');
  });

  it('a cancelled confirmation keeps the view as it was, without a message', async () => {
    run.mockResolvedValue(undefined);
    const modal = openModal();
    await modal.mint();
    expect(modal.status()).toEqual(STATUS);
    expect(modal.token()).toBeUndefined();
    expect(modal.busy()).toBe(false);
    expect(alert.error).not.toHaveBeenCalled();
  });

  it('a failed call shows the error', async () => {
    h.callable.mockRejectedValue(new Error('x'));
    await openModal().mint();
    expect(alert.error).toHaveBeenCalledTimes(1);
  });

  it('open shows the modal with the current status', async () => {
    h.callable.mockResolvedValue({ data: STATUS });
    create.mockResolvedValue({ present: vi.fn() });
    await TestBed.inject(ContactsDavService).open('scs');
    expect(create.mock.calls[0][0].componentProps).toEqual({ tenantId: 'scs', initial: STATUS });
  });
});
