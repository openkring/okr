import { afterEach, describe, expect, it, vi } from 'vitest';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { AlertController, ModalController, ToastController } from '@ionic/angular';
import { of } from 'rxjs';

import { ActivityService } from '@okr/activity-data-access';
import { ReservationService } from '@okr/relationship-reservation-data-access';
import { ChatStatusService, FirestoreService } from '@okr/shared-data-access';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { PersonModel, ReservationModel, ResourceModel } from '@okr/shared-models';
import { PersonService } from '@okr/subject-person-data-access';

import { ReservationStore } from './reservation.store';

vi.mock('./reservation-edit.modal', () => ({ ReservationEditModal: class ReservationEditModal {} }));

const resource = (okey: string): ResourceModel => Object.assign(new ResourceModel('bkg'), { okey, name: `Resource ${okey}` });
const person = Object.assign(new PersonModel('bkg'), { okey: 'p1', firstName: 'Anna', lastName: 'Muster' });

/** @param defaultResource the default resource of the tenant; most tenants have none */
function makeStore(defaultResource: ResourceModel | undefined, picked?: ResourceModel) {
  // the resource selection closes with onWillDismiss, the edit modal with onDidDismiss
  const createModal = vi.fn().mockResolvedValue({
    present: vi.fn(),
    onWillDismiss: vi.fn().mockResolvedValue(picked ? { role: 'confirm', data: picked } : { role: 'cancel' }),
    onDidDismiss: vi.fn().mockResolvedValue({ role: 'cancel' }),
  });
  const appStore = {
    tenantId: signal('bkg'),
    currentUser: signal(undefined),
    currentPerson: signal(person),
    defaultResource: signal(defaultResource),
    appConfig: signal({ locale: 'de-ch' }),
    getCategory: () => ({ items: [] }),
  };
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      ReservationStore,
      { provide: AppStore, useValue: appStore },
      { provide: ModalController, useValue: { create: createModal } },
      { provide: FirestoreService, useValue: { searchData: () => of([]), readModel: () => of(undefined) } },
      { provide: ReservationService, useValue: { list: () => of([]) } },
      { provide: I18nService, useValue: { translateAll: () => ({}) } },
      ...[AlertController, ToastController, ChatStatusService, ActivityService, PersonService, Router]
        .map(provide => ({ provide, useValue: {} })),
    ],
  });
  const store = TestBed.inject(ReservationStore);
  const proposed = (): ReservationModel | undefined =>
    createModal.mock.calls.map(([options]) => options.componentProps.reservation).find(r => !!r);
  return { store, createModal, proposed };
}

describe('ReservationStore.add', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('proposes the default resource of the tenant without asking', async () => {
    const { store, createModal, proposed } = makeStore(resource('default'));
    await store.add(false);
    expect(createModal).toHaveBeenCalledOnce();
    expect(proposed()?.resource?.key).toBe('default');
  });

  it('lets the user pick the resource when the tenant has no default one', async () => {
    const { store, createModal, proposed } = makeStore(undefined, resource('room'));
    await store.add(false);
    expect(createModal).toHaveBeenCalledTimes(2);
    expect(proposed()?.resource?.key).toBe('room');
    expect(proposed()?.reserver?.key).toBe('p1');
  });

  it('opens no reservation when the resource selection is closed', async () => {
    const { store, createModal, proposed } = makeStore(undefined);
    await store.add(false);
    expect(createModal).toHaveBeenCalledOnce();
    expect(proposed()).toBeUndefined();
  });
});
