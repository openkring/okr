// The save path of the login editor, from the row action to the closed modal (no rendering).
import { ElementRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActionSheetController, AlertController, ModalController, ToastController } from '@ionic/angular';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ update: vi.fn(), error: vi.fn(), showToast: vi.fn() }));
vi.mock('@okr/user-data-access', () => ({
  UserService: class UserService {}, updateFirebaseUser: h.update,
  getFirebaseUser: async () => ({ uid: 'u2', email: 'a@example.ch', displayName: 'Anna', phone: '', photoUrl: '' }),
}));
vi.mock('@okr/auth-feature', () => ({ StepUpRunner: class StepUpRunner {}, loadPasskeysModal: vi.fn() }));
vi.mock('@okr/auth-data-access', () => ({ AuthService: class AuthService {} }));
vi.mock('@okr/shared-feature', () => ({ ModelSelectService: class ModelSelectService {} }));
vi.mock('@okr/shared-i18n', () => ({ I18nService: class I18nService {} }));
vi.mock('@okr/shared-ui', () => ({ ChangeConfirmation: class {}, Header: class {}, openReport: vi.fn() }));
vi.mock('@okr/user-ui', () => ({ FbuserForm: class {} }));
vi.mock('@okr/subject-address-data-access', () => ({ AddressService: class AddressService {} }));
vi.mock('@okr/subject-address-util', () => ({ createFavoriteAddress: vi.fn() }));
vi.mock('@okr/subject-person-data-access', () => ({ PersonService: class PersonService {} }));
vi.mock('@okr/shared-util-angular', () => ({
  error: h.error, showToast: h.showToast,
  dismissOverlay: (c: { dismiss: (d: unknown, r: string) => unknown }, d: unknown, r: string) => c.dismiss(d, r),
}));
vi.mock('./user.store', () => ({ UserStore: class UserStore {} }));
vi.mock('./user-roles.saver', () => ({ UserRolesSaver: class UserRolesSaver {} }));

import { AuthService } from '@okr/auth-data-access';
import { StepUpRunner } from '@okr/auth-feature';
import { ModelSelectService } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { FirebaseUserModel } from '@okr/shared-models';
import { AddressService } from '@okr/subject-address-data-access';
import { PersonService } from '@okr/subject-person-data-access';
import { UserService } from '@okr/user-data-access';
import { FbuserEditModal } from './fbuser-edit.modal';
import { UserAccountActions } from './user-account-actions';
import { UserRolesSaver } from './user-roles.saver';
import { UserStore } from './user.store';

type Editor = { save: () => Promise<void>; formData: () => FirebaseUserModel; onFormDataChange: (f: FirebaseUserModel) => void;
  formDirty: { (): boolean; set: (v: boolean) => void } };

describe('login editor: save', () => {
  const run = vi.fn();
  const reload = vi.fn();
  const dismiss = vi.fn();
  let editor: Editor | undefined;
  let editing: Promise<void>;

  beforeEach(async () => {
    for (const mock of [h.error, h.showToast, reload, dismiss]) mock.mockReset();
    h.update.mockReset().mockResolvedValue(true);
    run.mockReset().mockImplementation((call: () => Promise<unknown>) => call());
    editor = undefined as Editor | undefined;
    const i18n = new Proxy({}, { get: (_t, key) => () => String(key) });
    const modalController = {
      create: async ({ componentProps }: { componentProps: Record<string, unknown> }) => {
        // the required inputs are set by hand: nothing is rendered
        const modal = TestBed.runInInjectionContext(() => new FbuserEditModal());
        Object.assign(modal, { fbuser: signal(componentProps['fbuser']), saveLogin: signal(componentProps['saveLogin']) });
        editor = modal as unknown as Editor;
        const closed = new Promise((resolve) => dismiss.mockImplementation(async (data: unknown, role: string) => { resolve({ data, role }); return true; }));
        return { present: async () => undefined, onWillDismiss: () => closed };
      },
    };
    const appStore = { env: { services: { imgixBaseUrl: '' }, useEmulators: false }, currentUser: () => undefined };
    TestBed.configureTestingModule({ providers: [
      UserAccountActions,
      { provide: UserStore, useValue: { i18n, appStore, reload } },
      { provide: StepUpRunner, useValue: { run } },
      { provide: ModalController, useValue: modalController },
      { provide: ElementRef, useValue: { nativeElement: { closest: () => ({ dismiss }) } } },
      { provide: I18nService, useValue: { translateAll: () => i18n } },
      ...[ActionSheetController, AlertController, ToastController, AuthService, PersonService, UserService, UserRolesSaver, AddressService, ModelSelectService]
        .map((provide) => ({ provide, useValue: {} })),
    ] });
    const actions = TestBed.inject(UserAccountActions) as unknown as { editFirebaseUser: (row: object) => Promise<void> };
    editing = actions.editFirebaseUser({ uid: 'u2' });
    await vi.waitFor(() => expect(editor).toBeDefined());
    editor?.onFormDataChange(Object.assign(new FirebaseUserModel(), editor.formData(), { email: 'new@example.ch' }));
    editor?.formDirty.set(true);
  });

  it('closes after the save and says so', async () => {
    await editor?.save();
    await editing;
    expect(h.update.mock.calls[0][0]).toMatchObject({ uid: 'u2', email: 'new@example.ch' });
    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(h.showToast).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('a cancelled dialog keeps the editor open with the input, without a toast; the next save works', async () => {
    run.mockResolvedValueOnce(undefined);
    await editor?.save();
    expect(dismiss).not.toHaveBeenCalled();
    expect(h.showToast).not.toHaveBeenCalled();
    expect(h.error).not.toHaveBeenCalled();
    expect(editor?.formDirty()).toBe(true);
    expect(editor?.formData()).toMatchObject({ email: 'new@example.ch', phone: '', photoUrl: '' });
    await editor?.save();
    await editing;
    expect(dismiss).toHaveBeenCalledTimes(1);
  });

  it('a failed save keeps the editor open with the input and shows the error', async () => {
    h.update.mockRejectedValueOnce(new Error('taken'));
    await editor?.save();
    expect(h.error).toHaveBeenCalledTimes(1);
    expect(dismiss).not.toHaveBeenCalled();
    expect(h.showToast).not.toHaveBeenCalled();
    expect(editor?.formDirty()).toBe(true);
    expect(editor?.formData()).toMatchObject({ email: 'new@example.ch' });
  });
});
