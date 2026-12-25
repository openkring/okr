// The save path of the user editor (no rendering).
import { ElementRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@okr/avatar-data-access', () => ({ AvatarService: class AvatarService {}, UploadService: class UploadService {} }));
vi.mock('@okr/avatar-feature', () => ({ AvatarToolbar: class {} }));
vi.mock('@okr/avatar-util', () => ({ newAvatarModel: vi.fn() }));
vi.mock('@okr/comment-feature', () => ({ CommentsCard: class {} }));
vi.mock('@okr/shared-feature', () => ({ AppStore: class AppStore {} }));
vi.mock('@okr/tenant-feature', () => ({ FeatureStore: class FeatureStore {} }));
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
import { defaultNotifications, NotificationSettings, PersonModel, PrivacyUsage, Roles, UserModel } from '@okr/shared-models';
import { FeatureStore } from '@okr/tenant-feature';
import { UserEditModal } from './user-edit.modal';

type Editor = {
  save: () => Promise<void>; cancel: () => Promise<void>; formDirty: () => boolean; showConfirmation: () => boolean; formValid: { set: (v: boolean) => void };
  onFormDataChange: (type: string, data: object) => void; userAuthVm: () => { roles: Roles }; userModelVm: () => { notes: string; tags: string };
  onTagsChanged: (tags: string) => void; tags: () => string; isReadOnly: () => boolean; isOtherTenant: () => boolean; headerTitle: () => string;
  userPrivacyVm: () => { usageEmail: PrivacyUsage }; userNotificationVm: () => { notifications: NotificationSettings };
  notificationValid: { set: (v: boolean) => void }; notificationSources: () => string[];
};

describe('user editor: save', () => {
  const dismiss = vi.fn();
  const saveUser = vi.fn();
  let user: UserModel;
  let editor: Editor;
  let modal: { dismiss: typeof dismiss; canDismiss?: boolean };

  beforeEach(() => {
    dismiss.mockReset().mockResolvedValue(true);
    modal = { dismiss };
    saveUser.mockReset().mockResolvedValue(true);
    user = Object.assign(new UserModel('scs'), { okey: 'u2', personKey: 'p2', loginEmail: 'a@example.ch', firstName: 'Anna', roles: { registered: true } });
    const person = Object.assign(new PersonModel('scs'), { okey: 'p2' });
    TestBed.configureTestingModule({ providers: [
      { provide: ElementRef, useValue: { nativeElement: { closest: () => modal } } },
      { provide: AppStore, useValue: { tenantId: () => 'scs' } },
      { provide: FeatureStore, useValue: { isEnabled: () => (block: string) => block !== 'trip' } },
      { provide: I18nService, useValue: { translateAll: () => new Proxy({}, { get: (_t, key) => () => String(key) }) } },
      ...[AvatarService, UploadService].map((provide) => ({ provide, useValue: {} })),
    ] });
    // the inputs are set by hand: nothing is rendered
    const component = TestBed.runInInjectionContext(() => new UserEditModal());
    Object.assign(component, { user: signal(user), person: signal(person), readOnly: signal(false), saveUser: signal(saveUser) });
    editor = component as unknown as Editor;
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
    expect(saveUser.mock.calls[1].slice(0, 2)).toEqual(saveUser.mock.calls[0].slice(0, 2));
    expect(dismiss).toHaveBeenCalledTimes(1);
  });

  it('hides the save bar, locks the forms and can not be closed while it saves', async () => {
    let finish: (saved: boolean) => void = () => undefined;
    saveUser.mockReturnValue(new Promise<boolean>((resolve) => { finish = resolve; }));
    const saving = editor.save();
    expect(editor.showConfirmation()).toBe(false);
    expect(editor.isReadOnly()).toBe(true);
    expect(editor.headerTitle()).toBe('update');
    expect(modal.canDismiss).toBe(false);
    await editor.save();
    expect(saveUser).toHaveBeenCalledTimes(1);
    finish(false);
    await saving;
    expect(editor.isReadOnly()).toBe(false);
    expect(modal.canDismiss).toBe(true);
    expect(editor.showConfirmation()).toBe(true);
  });

  it('lets the person close it when the save takes too long', async () => {
    vi.useFakeTimers();
    try {
      let finish: (saved: boolean) => void = () => undefined;
      saveUser.mockReturnValue(new Promise<boolean>((resolve) => { finish = resolve; }));
      const saving = editor.save();
      vi.advanceTimersByTime(15_000);
      expect(modal.canDismiss).toBe(true);
      expect(editor.isReadOnly()).toBe(true);
      finish(true);
      await saving;
    } finally {
      vi.useRealTimers();
    }
  });

  it('saves changed tags; «cancel» brings the stored ones back', async () => {
    editor.onTagsChanged('vip,new');
    expect(editor.tags()).toBe('vip,new');
    saveUser.mockResolvedValueOnce(false);
    await editor.save();
    expect(saveUser.mock.calls[0][0]).toMatchObject({ tags: 'vip,new', notes: 'new' });
    await editor.cancel();
    expect(editor.tags()).toBe('');
  });

  it('«cancel» after a partly failed save goes back to what is stored now; the next save keeps it', async () => {
    saveUser.mockImplementationOnce(async (edited: UserModel, _person: unknown, onStored: (stored: UserModel) => void) => {
      onStored({ ...user, roles: edited.roles });
      return false;
    });
    await editor.save();
    await editor.cancel();
    expect(editor.userAuthVm().roles).toEqual({ registered: true, admin: true });
    expect(editor.userModelVm().notes).toBe('');
    editor.onTagsChanged('vip');
    await editor.save();
    expect(saveUser.mock.calls[1][0]).toMatchObject({ tags: 'vip', roles: { registered: true, admin: true } });
  });

  it('writes the person again after it could not be saved', async () => {
    saveUser.mockImplementationOnce(async (edited: UserModel, _person: unknown, onStored: (stored: UserModel) => void) => {
      onStored(edited);
      return false;
    });
    await editor.save();
    await editor.save();
    expect(saveUser.mock.calls[1][1]).toMatchObject({ okey: 'p2', usageEmail: PrivacyUsage.Protected });
  });

  it('leaves the person out when no privacy setting changed', async () => {
    await editor.cancel();
    editor.onTagsChanged('vip');
    await editor.save();
    expect(saveUser.mock.calls[0][1]).toBeUndefined();
  });

  it('only shows a user of another tenant', () => {
    expect(editor.isOtherTenant()).toBe(false);
    const other = TestBed.runInInjectionContext(() => new UserEditModal());
    Object.assign(other, { user: signal(Object.assign(new UserModel('p13'), { okey: 'u3' })), person: signal(undefined), readOnly: signal(false) });
    const viewer = other as unknown as Editor;
    viewer.formValid.set(true);
    viewer.onTagsChanged('vip');
    expect(viewer.isOtherTenant()).toBe(true);
    expect(viewer.isReadOnly()).toBe(true);
    expect(viewer.showConfirmation()).toBe(false);
    expect(viewer.headerTitle()).toBe('view');
  });

  it('saves the edited notifications; «cancel» brings the stored ones back', async () => {
    const notifications = { ...defaultNotifications(), event: [] };
    editor.onFormDataChange('notification', { notifications });
    saveUser.mockResolvedValueOnce(false);
    await editor.save();
    expect(saveUser.mock.calls[0][0]).toMatchObject({ notifications });
    await editor.cancel();
    expect(editor.userNotificationVm().notifications).toEqual(defaultNotifications());
  });

  it('hides the save bar while the notifications are invalid, and offers only the sources in use', () => {
    editor.notificationValid.set(false);
    expect(editor.showConfirmation()).toBe(false);
    editor.notificationValid.set(true);
    expect(editor.showConfirmation()).toBe(true);
    expect(editor.notificationSources()).toContain('event');
    expect(editor.notificationSources()).not.toContain('trip');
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
