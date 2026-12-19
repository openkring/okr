// The save path of the user editor (no rendering).
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ModalController, Platform } from '@ionic/angular';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@okr/avatar-data-access', () => ({ AvatarService: class AvatarService {}, UploadService: class UploadService {} }));
vi.mock('@okr/avatar-feature', () => ({ AvatarToolbar: class {} }));
vi.mock('@okr/avatar-util', () => ({ newAvatarModel: vi.fn(), readAsFile: vi.fn() }));
vi.mock('@okr/comment-feature', () => ({ CommentsCard: class {} }));
vi.mock('@okr/shared-feature', () => ({ AppStore: class AppStore {} }));
vi.mock('@okr/shared-i18n', () => ({ I18nService: class I18nService {} }));
vi.mock('@okr/shared-ui', () => ({ ChangeConfirmation: class {}, Chips: class {}, Header: class {} }));
vi.mock('@okr/user-ui', () => ({
  UserAuthForm: class {}, UserDisplayForm: class {}, UserModelForm: class {}, UserNotificationForm: class {}, UserPrivacyForm: class {},
}));
vi.mock('@okr/shared-util-angular', () => ({
  dismissOverlay: (c: { dismiss: (d: unknown, r: string) => unknown }, d: unknown, r: string) => c.dismiss(d, r),
}));

import { AvatarService, UploadService } from '@okr/avatar-data-access';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { PersonModel, PrivacyUsage, Roles, UserModel } from '@okr/shared-models';
import { UserEditModal } from './user-edit.modal';

type Editor = {
  save: () => Promise<void>; cancel: () => Promise<void>; formDirty: () => boolean; showConfirmation: () => boolean; formValid: { set: (v: boolean) => void };
  onFormDataChange: (type: string, data: object) => void; userAuthVm: () => { roles: Roles }; userModelVm: () => { notes: string };
  userPrivacyVm: () => { usageEmail: PrivacyUsage };
};

describe('user editor: save', () => {
  const dismiss = vi.fn();
  const saveUser = vi.fn();
  let user: UserModel;
  let editor: Editor;

  beforeEach(() => {
    dismiss.mockReset().mockResolvedValue(true);
    saveUser.mockReset().mockResolvedValue(true);
    user = Object.assign(new UserModel('scs'), { okey: 'u2', personKey: 'p2', loginEmail: 'a@example.ch', firstName: 'Anna', roles: { registered: true } });
    const person = Object.assign(new PersonModel('scs'), { okey: 'p2' });
    TestBed.configureTestingModule({ providers: [
      { provide: ModalController, useValue: { dismiss } },
      { provide: I18nService, useValue: { translateAll: () => new Proxy({}, { get: (_t, key) => () => String(key) }) } },
      ...[AvatarService, UploadService, Platform, AppStore].map((provide) => ({ provide, useValue: {} })),
    ] });
    // the inputs are set by hand: nothing is rendered
    const modal = TestBed.runInInjectionContext(() => new UserEditModal());
    Object.assign(modal, { user: signal(user), person: signal(person), readOnly: signal(false), saveUser: signal(saveUser) });
    editor = modal as unknown as Editor;
    editor.formValid.set(true);
    editor.onFormDataChange('auth', { roles: { registered: true, admin: true } });
    editor.onFormDataChange('model', { ...editor.userModelVm(), notes: 'new' });
    editor.onFormDataChange('privacy', { ...editor.userPrivacyVm(), usageEmail: PrivacyUsage.Protected });
  });

  it('closes after the save', async () => {
    await editor.save();
    expect(saveUser).toHaveBeenCalledTimes(1);
    expect(saveUser.mock.calls[0][0]).toMatchObject({ okey: 'u2', firstName: 'Anna', notes: 'new', roles: { registered: true, admin: true } });
    expect(saveUser.mock.calls[0][1]).toMatchObject({ okey: 'p2', usageEmail: PrivacyUsage.Protected });
    expect(dismiss).toHaveBeenCalledExactlyOnceWith(undefined, 'confirm');
  });

  it('stays open with all input when nothing was saved; the next press works', async () => {
    saveUser.mockResolvedValueOnce(false);
    await editor.save();
    expect(dismiss).not.toHaveBeenCalled();
    expect(editor.showConfirmation()).toBe(true);
    expect(editor.userAuthVm().roles).toEqual({ registered: true, admin: true });
    expect(editor.userModelVm().notes).toBe('new');
    expect(editor.userPrivacyVm().usageEmail).toBe(PrivacyUsage.Protected);
    await editor.save();
    expect(saveUser.mock.calls[1]).toEqual(saveUser.mock.calls[0]);
    expect(dismiss).toHaveBeenCalledTimes(1);
  });

  it('hides the save bar while it saves', async () => {
    let finish: (saved: boolean) => void = () => undefined;
    saveUser.mockReturnValue(new Promise<boolean>((resolve) => { finish = resolve; }));
    const saving = editor.save();
    expect(editor.showConfirmation()).toBe(false);
    finish(false);
    await saving;
    expect(editor.showConfirmation()).toBe(true);
  });

  it('shows the bar again when the save throws', async () => {
    saveUser.mockRejectedValueOnce(new Error('no'));
    await expect(editor.save()).rejects.toThrow('no');
    expect(editor.showConfirmation()).toBe(true);
  });

  it('«cancel» after a save that did not go through brings the stored values back', async () => {
    saveUser.mockResolvedValueOnce(false);
    await editor.save();
    await editor.cancel();
    expect(editor.userAuthVm().roles).toEqual({ registered: true });
    expect(editor.userModelVm().notes).toBe('');
    expect(editor.formDirty()).toBe(false);
  });
});
