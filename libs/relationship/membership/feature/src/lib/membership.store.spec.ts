import { afterEach, describe, expect, it, vi } from 'vitest';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { AlertController, ModalController, ToastController } from '@ionic/angular';
import { of } from 'rxjs';

import { ActivityService } from '@okr/activity-data-access';
import { MembershipService } from '@okr/relationship-membership-data-access';
import { NewsletterSubscriptionService } from '@okr/relationship-newsletter-data-access';
import { OwnershipService } from '@okr/relationship-ownership-data-access';
import { ChatStatusService, FirestoreService } from '@okr/shared-data-access';
import { AppStore, ModelSelectService } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { GroupModel, MembershipModel, OrgModel, PersonModel, UserModel } from '@okr/shared-models';
import { AddressService } from '@okr/subject-address-data-access';
import { PersonService } from '@okr/subject-person-data-access';
import { FeatureStore } from '@okr/tenant-feature';
import { VcardExportService } from '@okr/vcard-feature';

import { _MembershipStore } from './membership.store';

vi.mock('firebase/functions', async (original) => ({
  ...(await original<typeof import('firebase/functions')>()),
  getFunctions: () => ({}),
  httpsCallable: () => vi.fn(),
}));
vi.mock('@okr/shared-config', async (original) => ({
  ...(await original<typeof import('@okr/shared-config')>()),
  activeFirebaseApp: () => ({}),
}));

const org = (okey: string): OrgModel => Object.assign(new OrgModel('bkg'), { okey, name: `Org ${okey}` });
const person = Object.assign(new PersonModel('bkg'), { okey: 'p1', firstName: 'Anna', lastName: 'Muster' });

/** @param defaultOrg the org of the tenant itself; bka and bkg have none */
function makeStore(defaultOrg: OrgModel | undefined, pickedOrg?: OrgModel, defaultGroup?: GroupModel, memberships: MembershipModel[] = []) {
  const orgs = [defaultOrg, pickedOrg].filter((o): o is OrgModel => !!o);
  const selectOrg = vi.fn().mockResolvedValue(pickedOrg);
  const createModal = vi.fn().mockResolvedValue({
    present: vi.fn(),
    onDidDismiss: vi.fn().mockResolvedValue({ role: 'cancel' }),
  });
  const appStore = {
    tenantId: signal('bkg'),
    currentUser: signal(memberships.length > 0 ? new UserModel('bkg') : undefined),
    currentPerson: signal(undefined),
    defaultOrg: signal(defaultOrg),
    defaultGroup: signal(defaultGroup),
    privacySettings: signal({}),
    getOrg: (key: string) => orgs.find(o => o.okey === key),
    getGroup: (key: string) => defaultGroup?.okey === key ? defaultGroup : undefined,
    tryGetCategory: () => undefined,
  };
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      _MembershipStore,
      { provide: AppStore, useValue: appStore },
      { provide: ModelSelectService, useValue: { selectOrg } },
      { provide: ModalController, useValue: { create: createModal } },
      { provide: FirestoreService, useValue: { searchData: vi.fn(() => of(memberships)) } },
      { provide: I18nService, useValue: { translateAll: () => ({}) } },
      ...[MembershipService, ToastController, AlertController, ChatStatusService, Router, PersonService, AddressService,
        OwnershipService, NewsletterSubscriptionService, FeatureStore, ActivityService, VcardExportService]
        .map(provide => ({ provide, useValue: {} })),
    ],
  });
  const store = TestBed.inject(_MembershipStore);
  const proposed = (): MembershipModel => createModal.mock.calls[0][0].componentProps.membership;
  return { store, selectOrg, createModal, proposed };
}

describe('MembershipStore.add', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('proposes the default org of the tenant without asking', async () => {
    const { store, selectOrg, proposed } = makeStore(org('bkg'));
    store.setMember(person, 'person');
    store.setOrgId();
    await store.add(false);
    expect(selectOrg).not.toHaveBeenCalled();
    expect(proposed()).toMatchObject({ memberKey: 'p1', memberModelType: 'person', orgKey: 'bkg' });
  });

  it('lets the user pick the org when the tenant has no org of its own', async () => {
    const { store, selectOrg, proposed } = makeStore(undefined, org('swico'));
    store.setMember(person, 'person');
    store.setOrgId();
    await store.add(false);
    expect(selectOrg).toHaveBeenCalledOnce();
    expect(proposed()).toMatchObject({ memberKey: 'p1', orgKey: 'swico', orgName: 'Org swico' });
  });

  it('opens nothing further when the org selection is closed', async () => {
    const { store, createModal } = makeStore(undefined);
    store.setMember(person, 'person');
    await store.add(false);
    expect(createModal).not.toHaveBeenCalled();
  });

  it('proposes the default group for a person, and the default org for an org', async () => {
    const group = Object.assign(new GroupModel('sc7'), { okey: 'sc7_eigentumer', name: 'Eigentümer' });
    const forPerson = makeStore(org('sc7'), undefined, group);
    forPerson.store.setMember(person, 'person');
    forPerson.store.setOrgId();
    await forPerson.store.add(false);
    expect(forPerson.proposed()).toMatchObject({ memberKey: 'p1', orgKey: 'sc7_eigentumer', orgModelType: 'group' });

    const forOrg = makeStore(org('sc7'), undefined, group);
    forOrg.store.setMember(org('swico'), 'org');
    forOrg.store.setOrgId();
    await forOrg.store.add(false);
    expect(forOrg.proposed()).toMatchObject({ memberKey: 'swico', orgKey: 'sc7', orgModelType: 'org' });
  });

  it('keeps an org as an org member (org edit modal)', async () => {
    const { store, proposed } = makeStore(org('bkg'));
    store.setMember(org('swico'), 'org');
    store.setOrgId();
    await store.add(false);
    expect(proposed()).toMatchObject({ memberKey: 'swico', memberModelType: 'org', orgKey: 'bkg' });
  });
});

describe('MembershipStore lists', () => {
  afterEach(() => TestBed.resetTestingModule());

  const nextYear = new Date().getFullYear() + 1;
  const membership = (okey: string, over: Partial<MembershipModel>): MembershipModel => Object.assign(new MembershipModel('bkg'), {
    okey, memberKey: okey, memberModelType: 'person', orgKey: 'bkg', orgModelType: 'org', state: 'active',
    dateOfEntry: '20200101', dateOfExit: '99991231', relIsLast: true,
  }, over);

  it('counts persons only, each from the entry date on, and keeps future applications', async () => {
    const { store } = makeStore(org('bkg'), undefined, undefined, [
      membership('old', { memberKey: 'p1', dateOfExit: `${nextYear - 1}1231`, relIsLast: false }),
      membership('new', { memberKey: 'p1', state: 'passive', dateOfEntry: `${nextYear}0101` }),
      membership('passive', { state: 'passive' }),
      membership('group', { memberModelType: 'group' }),
      membership('applied', { state: 'applied', dateOfEntry: `${nextYear}0101` }),
    ]);
    store.setOrgId();
    TestBed.tick();
    await vi.waitFor(() => expect(store.personsCount()).toBeGreaterThan(0));

    const keys = (listId: string) => store.getFilteredMemberships(listId).map(m => m.okey);
    expect(keys('memberships')).toEqual(['old', 'passive']);
    expect(store.personsCount()).toBe(store.activeCount() + store.passiveCount());
    expect(keys('active')).toEqual(['old']);
    expect(keys('passive')).toEqual(['passive']);
    expect(keys('applied')).toEqual(['applied']);
  });
});
