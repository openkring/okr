import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ToastController } from '@ionic/angular';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ setUserRoles: vi.fn(), error: vi.fn(), log: [] as string[] }));
vi.mock('@okr/user-data-access', () => ({ setUserRoles: h.setUserRoles, UserService: class UserService {} }));
vi.mock('@okr/auth-feature', () => ({ StepUpRunner: class StepUpRunner {} }));
vi.mock('@okr/shared-i18n', () => ({ I18nService: class I18nService {} }));
vi.mock('@okr/shared-util-angular', () => ({ error: h.error }));

import { StepUpRunner } from '@okr/auth-feature';
import { I18nService } from '@okr/shared-i18n';
import { UserModel } from '@okr/shared-models';
import { UserService } from '@okr/user-data-access';
import {
  convertFormsToUser, convertUserToAuthForm, convertUserToDisplayForm, convertUserToModelForm, convertUserToNotificationForm, convertUserToPrivacyForm
} from '@okr/user-util';
import { UserRolesSaver } from './user-roles.saver';

const user = (roles: object, over: object = {}): UserModel =>
  Object.assign(new UserModel('scs'), { okey: 'u2', personKey: 'p2', loginEmail: 'a@example.ch', firstName: 'Anna', roles }, over);

/** What UserEditModal.save() hands back after only the roles were edited. */
const editedByModal = (stored: UserModel, roles: object): UserModel => convertFormsToUser(
  { ...convertUserToAuthForm(stored), roles }, convertUserToDisplayForm(stored), convertUserToModelForm(stored),
  convertUserToNotificationForm(stored), convertUserToPrivacyForm(stored), { ...stored },
);

describe('UserRolesSaver', () => {
  const update = vi.fn();
  const run = vi.fn();
  let saver: UserRolesSaver;

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    h.log = [];
    h.error.mockReset();
    h.setUserRoles.mockReset().mockImplementation(async () => { h.log.push('roles'); return true; });
    update.mockReset().mockImplementation(async () => { h.log.push('rest'); return 'u2'; });
    run.mockReset().mockImplementation((call: () => Promise<unknown>) => call());
    TestBed.configureTestingModule({ providers: [
      { provide: StepUpRunner, useValue: { run } },
      { provide: UserService, useValue: { update } },
      { provide: ToastController, useValue: {} },
      { provide: I18nService, useValue: { translateAll: () => ({ update_error: signal('save error') }) } },
    ] });
    saver = TestBed.inject(UserRolesSaver);
  });

  it('saves the roles first, then the rest without the roles', async () => {
    await saver.saveUser(user({ registered: true, treasurer: true }), user({ registered: true }));
    expect(h.log).toEqual(['roles', 'rest']);
    expect(h.setUserRoles).toHaveBeenCalledWith('u2', { registered: true, treasurer: true });
    expect(update.mock.calls[0][0]).toMatchObject({ okey: 'u2', firstName: 'Anna', tenants: ['scs'] });
    expect(update.mock.calls[0][0]).not.toHaveProperty('roles');
  });

  it('does not call the server for unchanged roles', async () => {
    await saver.saveUser(user({ registered: true, admin: false }), user({ registered: true }));
    expect(run).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('a cancelled dialog shows no error; the other fields are saved', async () => {
    run.mockResolvedValue(undefined);
    expect(await saver.saveRoles('u2', {}, { admin: true })).toBe('cancelled');
    await saver.saveUser(user({ admin: true }, { notes: 'new' }), user({}));
    expect(h.error).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0][0]).not.toHaveProperty('roles');
  });

  it('a refusal shows the save error; the other fields are saved', async () => {
    h.setUserRoles.mockRejectedValue(new Error('no'));
    await saver.saveUser(user({ admin: true }, { notes: 'new' }), user({}));
    expect(h.error).toHaveBeenCalledTimes(1);
    expect(h.error.mock.calls[0][1]).toBe('save error');
    expect(update).toHaveBeenCalledTimes(1);
  });

  it.each(['cancelled', 'failed'])('writes nothing and says nothing more when only the roles changed and they were %s', async (outcome) => {
    if (outcome === 'cancelled') run.mockResolvedValue(undefined);
    else h.setUserRoles.mockRejectedValue(new Error('no'));
    await saver.saveUser(user({ admin: true }), user({}));
    expect(update).not.toHaveBeenCalled();
    expect(h.error).toHaveBeenCalledTimes(outcome === 'failed' ? 1 : 0);
  });

  it('does not take a default that the editor filled in on an old document for a change', async () => {
    run.mockResolvedValue(undefined);
    const stored = user({});
    for (const key of ['notes', 'showHelpers', 'newsDelivery'] as const) delete (stored as Partial<UserModel>)[key];
    const before = structuredClone(stored);
    await saver.saveUser(editedByModal(stored, { admin: true }), stored);
    expect(update).not.toHaveBeenCalled();
    expect(stored).toEqual(before);
  });

  it('writes the rest when the roles were saved, also if nothing else changed', async () => {
    await saver.saveUser(user({ admin: true }), user({}));
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('tells a saved change', async () => {
    expect(await saver.saveRoles('u2', { admin: true }, {})).toBe('saved');
    expect(await saver.saveRoles('u2', undefined, {})).toBe('unchanged');
  });
});
