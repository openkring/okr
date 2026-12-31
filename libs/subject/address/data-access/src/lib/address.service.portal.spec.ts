import { TestBed } from '@angular/core/testing';
import { deleteApp, getApps } from 'firebase/app';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ActivityService } from '@okr/activity-data-access';
import { ENV, initOkrFirebaseApp, OkrEnvironment, resetActiveFirebaseAppForTests } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { I18nService } from '@okr/shared-i18n';
import { AlertService } from '@okr/shared-util-angular';

import { AddressService } from './address.service';

/** Only the transport is faked: `getFunctions` stays real, so a missing default app throws as in the portal. */
const transport = vi.hoisted(() => ({ httpsCallable: vi.fn() }));
vi.mock('firebase/functions', async (original) => ({
  ...(await original<typeof import('firebase/functions')>()), httpsCallable: transport.httpsCallable,
}));

/** The Kring portal (runtime mode): the only Firebase app is named after the tenant, there is no default app. */
describe('AddressService callables without a default Firebase app', () => {
  let service: AddressService;

  beforeEach(() => {
    transport.httpsCallable.mockReset();
    transport.httpsCallable.mockImplementation((_functions: unknown, name: string) => async () => ({
      data: name === 'searchSwissAddress' ? { hits: [] } : { residenceKey: 'r1', locationKey: 'l1' },
    }));
    const env = { tenantId: 'kring', firebase: { apiKey: 'x', appId: 'x', projectId: 'x' } } as unknown as OkrEnvironment;
    initOkrFirebaseApp(env, 'runtime');
    TestBed.configureTestingModule({
      providers: [
        { provide: ENV, useValue: env },
        { provide: FirestoreService, useValue: {} },
        { provide: ActivityService, useValue: {} },
        { provide: I18nService, useValue: { translateAll: () => ({}) } },
        { provide: AlertService, useValue: {} },
      ],
    });
    service = TestBed.inject(AddressService);
  });

  afterEach(async () => {
    await Promise.all(getApps().map((app) => deleteApp(app)));
    resetActiveFirebaseAppForTests();
  });

  const target = { manual: { streetName: 'Testweg', streetNumber: '1', zipCode: '8000', city: 'Zürich', countryCode: 'CH' } };

  it.each<[string, () => Promise<unknown>]>([
    ['searchSwissAddress', () => service.searchSwissAddress('Testweg 1')],
    ['recordPostalMove', () => service.recordMove({ parentKey: 'person.p1', target, addressValue2: '', validFrom: '20270101' })],
    ['correctPostalAddress', () => service.correctAddress('r1', target, '')],
    ['cancelPostalMove', () => service.cancelMove('r1')],
  ])('%s runs on the app of the tenant', async (name, call) => {
    expect(getApps().map((app) => app.name)).toEqual(['kring']);
    await call();
    expect(transport.httpsCallable).toHaveBeenCalledWith(
      expect.objectContaining({ app: expect.objectContaining({ name: 'kring' }), region: 'europe-west6' }), name);
  });
});
