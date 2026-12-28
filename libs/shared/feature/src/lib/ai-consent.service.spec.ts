import { Injector, runInInjectionContext, signal } from '@angular/core';
import { ModalController } from '@ionic/angular';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AI_CONSENT_VERSION } from '@okr/shared-constants';
import { UserModel } from '@okr/shared-models';

vi.mock('@okr/shared-data-access', () => ({ FirestoreService: class {} }));
vi.mock('@okr/shared-i18n', () => ({ I18nService: class {} }));
vi.mock('./app.store', () => ({ AppStore: class {} }));
vi.mock('./ai-consent.modal', () => ({ AiConsentModal: class {} }));

import { FirestoreService } from '@okr/shared-data-access';
import { I18nService } from '@okr/shared-i18n';
import { AiConsentService } from './ai-consent.service';
import { AppStore } from './app.store';

const user = (fields: Partial<UserModel> = {}) => ({ okey: 'u1', ...fields }) as UserModel;
const granted = { aiConsent: 'granted', aiConsentVersion: AI_CONSENT_VERSION } as const;
const declined = { aiConsent: 'declined', aiConsentVersion: AI_CONSENT_VERSION } as const;

describe('AiConsentService', () => {
  const currentUser = signal<UserModel | undefined>(undefined);
  const firestore = { updateFieldsFromStored: vi.fn<(collection: string, key: string, decide: (stored: unknown) => unknown, message?: string) => Promise<unknown>>() };
  /** what the member does in the open question */
  let onQuestion: () => Promise<unknown>;
  const modals = { create: vi.fn() };
  let service: AiConsentService;

  beforeEach(() => {
    vi.clearAllMocks();
    currentUser.set(user());
    onQuestion = async () => undefined;
    firestore.updateFieldsFromStored.mockImplementation(async (_collection, _key, decide) => decide({}));
    modals.create.mockImplementation(async () => ({ present: vi.fn(), onDidDismiss: () => onQuestion() }));
    const injector = Injector.create({ providers: [
      { provide: AppStore, useValue: { currentUser } },
      { provide: FirestoreService, useValue: firestore },
      { provide: I18nService, useValue: { translate: (key: string) => of(key) } },
      { provide: ModalController, useValue: modals },
    ] });
    service = runInInjectionContext(injector, () => new AiConsentService());
  });

  it('uses a stored answer without asking', async () => {
    currentUser.set(user(granted));
    expect(await service.ensure()).toBe(true);
    currentUser.set(user(declined));
    expect(await service.ensure()).toBe(false);
    expect(modals.create).not.toHaveBeenCalled();
  });

  it('asks again for a new version of the question', async () => {
    currentUser.set(user({ aiConsent: 'granted', aiConsentVersion: '2000-01' }));
    expect(await service.ensure()).toBe(false);
    expect(modals.create).toHaveBeenCalledTimes(1);
  });

  it('without a signed-in user: no, and no question', async () => {
    currentUser.set(undefined);
    expect(await service.ensure()).toBe(false);
    expect(modals.create).not.toHaveBeenCalled();
  });

  it('parallel callers share one question and its answer', async () => {
    onQuestion = () => service.set('granted');
    expect(await Promise.all([service.ensure(), service.ensure()])).toEqual([true, true]);
    expect(modals.create).toHaveBeenCalledTimes(1);
    expect(firestore.updateFieldsFromStored).toHaveBeenCalledWith('users', 'u1', expect.any(Function), expect.any(String));
    expect(await firestore.updateFieldsFromStored.mock.results[0].value).toEqual({ ...granted, aiConsentAt: expect.stringMatching(/^\d{8}$/) });
  });

  it('counts the answer before the user document streams back, and does not ask a second time', async () => {
    onQuestion = () => service.set('declined');
    expect(await service.ensure()).toBe(false);
    expect(await service.ensure()).toBe(false);
    expect(modals.create).toHaveBeenCalledTimes(1);
  });

  it('a later stored answer wins over the local one', async () => {
    await service.set('granted');
    expect(service.granted()).toBe(true);
    currentUser.set(user(declined));
    expect(service.granted()).toBe(false);
  });

  it('closed without an answer: no, nothing stored, asked again next time', async () => {
    expect(await service.ensure()).toBe(false);
    expect(await service.ensure()).toBe(false);
    expect(firestore.updateFieldsFromStored).not.toHaveBeenCalled();
    expect(modals.create).toHaveBeenCalledTimes(2);
  });

  it('an answer that cannot be saved counts as no', async () => {
    firestore.updateFieldsFromStored.mockResolvedValue(undefined);
    onQuestion = () => service.set('granted');
    expect(await service.ensure()).toBe(false);
    expect(service.granted()).toBe(false);
  });

  it('a question that cannot be shown counts as no and can be asked again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    modals.create.mockRejectedValueOnce(new Error('chunk'));
    expect(await service.ensure()).toBe(false);
    onQuestion = () => service.set('granted');
    expect(await service.ensure()).toBe(true);
  });
});
