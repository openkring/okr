import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ToastController } from '@ionic/angular';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ setUserRoles: vi.fn(), error: vi.fn(), log: [] as string[] }));
vi.mock('@okr/user-data-access', () => ({ setUserRoles: h.setUserRoles, UserService: class UserService {} }));
vi.mock('@okr/auth-feature', () => ({ StepUpRunner: class StepUpRunner {} }));
vi.mock('@okr/shared-i18n', () => ({ I18nService: class I18nService {} }));
vi.mock('@okr/shared-data-access', () => ({ FirestoreService: class FirestoreService {} }));
vi.mock('@okr/shared-feature', () => ({ AppStore: class AppStore {} }));
vi.mock('@okr/shared-util-angular', () => ({ error: h.error }));

import { StepUpRunner } from '@okr/auth-feature';
import { FirestoreService } from '@okr/shared-data-access';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { defaultNotifications, DeliveryChannel, PersonModel, UserModel } from '@okr/shared-models';
import { UserService } from '@okr/user-data-access';
import { UserRolesSaver } from './user-roles.saver';

const user = (roles: object, over: object = {}): UserModel =>
  Object.assign(new UserModel('scs'), { okey: 'u2', personKey: 'p2', loginEmail: 'a@example.ch', firstName: 'Anna', roles }, over);

const person = Object.assign(new PersonModel('scs'), { okey: 'p2' });

describe('UserRolesSaver', () => {
  const update = vi.fn();
  const saveNotifications = vi.fn();
  const updatePerson = vi.fn();
  const reloadPersons = vi.fn();
  const run = vi.fn();
  let saver: UserRolesSaver;

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    h.log = [];
    h.error.mockReset();
    h.setUserRoles.mockReset().mockImplementation(async () => { h.log.push('roles'); return true; });
    update.mockReset().mockImplementation(async () => { h.log.push('rest'); return 'u2'; });
    saveNotifications.mockReset().mockResolvedValue(true);
    updatePerson.mockReset().mockImplementation(async () => { h.log.push('person'); return 'p2'; });
    reloadPersons.mockReset();
    run.mockReset().mockImplementation((call: () => Promise<unknown>) => call());
    TestBed.configureTestingModule({ providers: [
      { provide: StepUpRunner, useValue: { run } },
      { provide: UserService, useValue: { update, saveNotifications } },
      { provide: FirestoreService, useValue: { updateModel: updatePerson } },
      { provide: AppStore, useValue: { tenantId: () => 'scs', reloadPersons } },
      { provide: ToastController, useValue: {} },
      { provide: I18nService, useValue: { translateAll: () => ({ update_error: signal('save error'), privacy_error: signal('privacy error'), other_tenant: signal('other tenant') }) } },
    ] });
    saver = TestBed.inject(UserRolesSaver);
  });

  describe('the save of the user editor', () => {
    it('saves the roles first, then the rest without the roles, then the person', async () => {
      const save = saver.editorSave(user({ registered: true }));
      expect(await save(user({ registered: true, treasurer: true }), person)).toBe(true);
      expect(h.log).toEqual(['roles', 'rest', 'person']);
      expect(h.setUserRoles).toHaveBeenCalledWith('u2', { registered: true, treasurer: true });
      expect(update.mock.calls[0][0]).toMatchObject({ okey: 'u2', firstName: 'Anna', tenants: ['scs'] });
      expect(update.mock.calls[0][0]).not.toHaveProperty('roles');
      expect(reloadPersons).toHaveBeenCalledTimes(1);
    });

    it('does not call the server for unchanged roles; the other fields are saved', async () => {
      const save = saver.editorSave(user({ registered: true }));
      expect(await save(user({ registered: true, admin: false }, { notes: 'new' }))).toBe(true);
      expect(run).not.toHaveBeenCalled();
      expect(h.log).toEqual(['rest']);
      expect(update.mock.calls[0][0]).not.toHaveProperty('roles');
    });

    it.each(['cancelled', 'failed'])('writes nothing at all when the roles were %s; only a failure shows an error', async (outcome) => {
      if (outcome === 'cancelled') run.mockResolvedValue(undefined);
      else h.setUserRoles.mockRejectedValue(new Error('no'));
      const save = saver.editorSave(user({}));
      expect(await save(user({ admin: true }, { notes: 'new' }), person)).toBe(false);
      expect(h.log).toEqual([]);
      expect(h.error.mock.calls.map((call) => call[1])).toEqual(outcome === 'failed' ? ['save error'] : []);
    });

    it('asks again at the next press after a cancel', async () => {
      run.mockResolvedValueOnce(undefined);
      const save = saver.editorSave(user({}));
      expect(await save(user({ admin: true }))).toBe(false);
      expect(await save(user({ admin: true }))).toBe(true);
      expect(h.log).toEqual(['roles', 'rest']);
    });

    it.each(['person', 'rest'])('a failed write of the %s tells so; the next press does not send the roles again', async (part) => {
      (part === 'person' ? updatePerson : update).mockResolvedValueOnce(undefined);
      const save = saver.editorSave(user({}));
      expect(await save(user({ admin: true }), person)).toBe(false);
      // a person that can not be saved costs none of the user's fields, and its message says so
      if (part === 'person') {
        expect(h.log).toEqual(['roles', 'rest']);
        expect(updatePerson.mock.calls[0][4]).toBe('privacy error');
      } else expect(updatePerson).not.toHaveBeenCalled();
      expect(await save(user({ admin: true }), person)).toBe(true);
      expect(run).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['roles', { admin: true }, ''],
      ['rest', { admin: true }, 'new'],
    ])('tells what is stored when the write after the %s fails', async (part, roles, notes) => {
      (part === 'roles' ? update : updatePerson).mockResolvedValueOnce(undefined);
      const onStored = vi.fn();
      expect(await saver.editorSave(user({}))(user({ admin: true }, { notes: 'new' }), person, onStored)).toBe(false);
      expect(onStored.mock.lastCall?.[0]).toMatchObject({ okey: 'u2', roles, notes });
    });

    it('saves the notifications after the rest and before the person, against the stored choice', async () => {
      saveNotifications.mockImplementation(async () => { h.log.push('notifications'); return true; });
      const legacy = user({}, { notifications: undefined, newsDelivery: [DeliveryChannel.Email] });
      const notifications = { ...defaultNotifications(), event: [] };
      expect(await saver.editorSave(legacy)(user({}, { notifications }), person)).toBe(true);
      expect(h.log).toEqual(['rest', 'notifications', 'person']);
      const [key, before, after] = saveNotifications.mock.calls[0];
      expect(key).toBe('u2');
      expect(before.invitation).toEqual([DeliveryChannel.Email]);
      expect(after).toEqual(notifications);
    });

    it('takes an invoice that had to be repaired out of the baseline, so that it is written', async () => {
      const stored = user({}, { notifications: { ...defaultNotifications(), invoice: [] } });
      await saver.editorSave(stored)(user({}, { notifications: { ...defaultNotifications(), event: [] } }));
      expect(saveNotifications.mock.calls[0][1]).not.toHaveProperty('invoice');
    });

    it('leaves a repaired invoice alone while only other fields change, and still writes it with a later change', async () => {
      const stored = user({}, { notifications: { ...defaultNotifications(), invoice: [] } });
      const save = saver.editorSave(stored);
      const onStored = vi.fn();
      expect(await save(user({}, { notes: 'new' }), undefined, onStored)).toBe(true);
      expect(update).toHaveBeenCalledTimes(1);
      expect(saveNotifications).not.toHaveBeenCalled();
      expect(onStored.mock.lastCall?.[0]).toMatchObject({ notes: 'new', notifications: { invoice: [] } });
      await save(user({}, { notifications: { ...defaultNotifications(), event: [] } }));
      expect(saveNotifications.mock.calls[0][1]).not.toHaveProperty('invoice');
    });

    it('stays open when the notifications fail, tells what is stored, and tries them again', async () => {
      saveNotifications.mockResolvedValueOnce(false);
      const onStored = vi.fn();
      const edited = user({}, { notes: 'new', notifications: { ...defaultNotifications(), event: [] } });
      const save = saver.editorSave(user({}));
      expect(await save(edited, person, onStored)).toBe(false);
      expect(updatePerson).not.toHaveBeenCalled();
      expect(onStored.mock.lastCall?.[0]).toMatchObject({ notes: 'new', notifications: defaultNotifications() });
      expect(await save(edited, person)).toBe(true);
      expect(saveNotifications.mock.calls[1].slice(0, 3)).toEqual(saveNotifications.mock.calls[0].slice(0, 3));
      expect(await save(user({}, { notifications: { ...edited.notifications, news: [] } }), person)).toBe(true);
      expect(saveNotifications.mock.calls[2][1].event).toEqual([]);
    });

    it('tells nothing as stored when the roles were cancelled', async () => {
      run.mockResolvedValueOnce(undefined);
      const onStored = vi.fn();
      await saver.editorSave(user({}))(user({ admin: true }), person, onStored);
      expect(onStored).not.toHaveBeenCalled();
    });

    it('saves nothing of a user of another tenant and says so', async () => {
      const other = { tenants: ['p13'] };
      const save = saver.editorSave(user({}, other));
      expect(await save(user({ admin: true }, other), person)).toBe(false);
      expect(h.log).toEqual([]);
      expect(h.error.mock.calls.map((call) => call[1])).toEqual(['other tenant']);
    });

    it('sends the roles when they were changed once more after a failed write', async () => {
      update.mockResolvedValueOnce(undefined);
      const save = saver.editorSave(user({}));
      await save(user({ admin: true }));
      await save(user({}));
      expect(h.setUserRoles.mock.calls.map((call) => call[1])).toEqual([{ admin: true }, {}]);
    });
  });

  it('tells the outcome of a role change', async () => {
    expect(await saver.saveRoles('u2', { admin: true }, {})).toBe('saved');
    expect(await saver.saveRoles('u2', undefined, {})).toBe('unchanged');
    run.mockResolvedValue(undefined);
    expect(await saver.saveRoles('u2', {}, { admin: true })).toBe('cancelled');
    expect(h.error).not.toHaveBeenCalled();
    run.mockRejectedValue(new Error('no'));
    expect(await saver.saveRoles('u2', {}, { admin: true })).toBe('failed');
    expect(h.error).toHaveBeenCalledTimes(1);
  });
});
