// What the operator actions do with the answers of the step-up (spec 1.228, Plan F). Nothing is rendered.
import { TestBed } from '@angular/core/testing';
import { ActionSheetController, AlertController, ModalController, ToastController } from '@ionic/angular';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ confirm: vi.fn(), showToast: vi.fn() }));
vi.mock('@okr/auth-feature', () => ({ StepUpRunner: class StepUpRunner {} }));
vi.mock('@okr/security-event-data-access', () => ({ SecurityEventService: class SecurityEventService {} }));
vi.mock('@okr/shared-feature', () => ({ AppStore: class AppStore {} }));
vi.mock('@okr/shared-i18n', () => ({ I18nService: class I18nService {} }));
vi.mock('@okr/shared-pipes', () => ({ SvgIconPipe: class {} }));
vi.mock('@okr/shared-ui', () => ({ ButtonCopy: class {}, Header: class {}, Spinner: class {} }));
vi.mock('@okr/shared-util-angular', () => ({
  confirm: h.confirm, showToast: h.showToast, createActionSheetButton: vi.fn(), createActionSheetDivider: vi.fn(),
  createActionSheetOptions: vi.fn(), resourceParams: (f: () => unknown) => f,
}));

import { StepUpRunner } from '@okr/auth-feature';
import { SecurityEventService } from '@okr/security-event-data-access';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { SecurityEventDetailModal } from './security-event-detail.modal';
import { SecurityReportStore } from './security-report.store';

const run = vi.fn();
const service = {
  handle: vi.fn(), exportReport: vi.fn(), downloadReport: vi.fn(),
  read: () => of(undefined), history: () => of([]), activities: () => of([]), activitiesByIp: () => of([]),
};
const REPORT = { path: 'security-reports/1.zip', sha256: 'abc', downloadUrl: 'https://x' };

beforeEach(() => {
  for (const mock of [h.showToast, service.handle, service.downloadReport]) mock.mockReset();
  h.confirm.mockReset().mockResolvedValue(true);
  service.exportReport.mockReset().mockResolvedValue(REPORT);
  run.mockReset().mockImplementation((call: () => Promise<unknown>) => call());
  const i18n = new Proxy({}, { get: (_t, key) => () => String(key) });
  TestBed.configureTestingModule({ providers: [
    { provide: StepUpRunner, useValue: { run } },
    { provide: SecurityEventService, useValue: service },
    { provide: AppStore, useValue: { env: { services: { imgixBaseUrl: '' } }, fbUser: () => undefined, currentUser: () => undefined } },
    { provide: I18nService, useValue: { translateAll: () => i18n, getActiveLang: () => 'de' } },
    ...[ActionSheetController, AlertController, ModalController, ToastController].map((provide) => ({ provide, useValue: {} })),
  ] });
});

describe('SecurityReportStore', () => {
  it('a cancelled confirmation keeps the earlier checksum, downloads nothing and lets the next report start', async () => {
    const store = TestBed.inject(SecurityReportStore);
    await store.download('e1', 'x');
    const results = store.results();
    expect(results).toMatchObject([{ sha256: 'abc', textKey: 'report_ready' }]);
    run.mockResolvedValueOnce(undefined);
    await store.download('e1', 'x');
    expect(store.results()).toEqual(results);
    expect(store.running()).toBeUndefined();
    expect(service.downloadReport).toHaveBeenCalledTimes(1);
    await store.download('e1', 'x');
    expect(service.downloadReport).toHaveBeenCalledTimes(2);
  });
});

describe('disableAccount', () => {
  const disable = async (): Promise<void> => {
    const modal = TestBed.runInInjectionContext(() => new SecurityEventDetailModal());
    Object.assign(modal, { event: () => ({ okey: 'e1', uid: 'u1', loginName: 'anna' }), personName: () => 'Anna' });
    await (modal as unknown as { run: (a: string) => Promise<void> }).run('disableAccount');
  };

  it('says it is done', async () => {
    service.handle.mockResolvedValue({ ok: true });
    await disable();
    expect(service.handle).toHaveBeenCalledWith({ eventKey: 'e1', action: 'disableAccount' });
    expect(h.showToast.mock.calls.map((c) => c[1])).toEqual(['result_done']);
  });

  it('a cancelled confirmation shows no message', async () => {
    run.mockResolvedValue(undefined);
    await disable();
    expect(h.showToast).not.toHaveBeenCalled();
  });
});

describe('allowOnce', () => {
  const allow = async (): Promise<void> => {
    const modal = TestBed.runInInjectionContext(() => new SecurityEventDetailModal());
    Object.assign(modal, { event: () => ({ okey: 'e1', uid: 'u1', loginName: 'anna', country: 'BR' }), personName: () => 'Anna' });
    Object.assign((modal as unknown as { i18n: object }), { i18n: { confirm_allow_once: () => '{name} aus {country}, 24 Stunden', ok: () => 'ok', cancel: () => 'cancel', result_done: () => 'done' } });
    await (modal as unknown as { run: (a: string) => Promise<void> }).run('allowOnce');
  };

  it('names the person and the country in the confirmation', async () => {
    service.handle.mockResolvedValue({ ok: true });
    await allow();
    expect(h.confirm.mock.calls[0][1]).toBe('Anna aus Brasilien, 24 Stunden');
    expect(service.handle).toHaveBeenCalledWith({ eventKey: 'e1', action: 'allowOnce' });
  });

  it('does nothing when the operator says no', async () => {
    h.confirm.mockResolvedValue(false);
    await allow();
    expect(service.handle).not.toHaveBeenCalled();
  });
});
