// The question before an absence is deleted (no rendering).
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AlertController, ModalController, ToastController } from '@ionic/angular';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@okr/shared-feature', () => ({ AppStore: class AppStore {} }));
vi.mock('@okr/shared-i18n', () => ({ I18nService: class I18nService {} }));
vi.mock('@okr/relationship-absence-data-access', () => ({ AbsenceService: class AbsenceService {} }));

import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { AbsenceModel, AvatarInfo, UserModel } from '@okr/shared-models';

import { AbsenceService } from '@okr/relationship-absence-data-access';

import { AbsenceStore } from './absence.store';

describe('AbsenceStore.remove', () => {
  const createAlert = vi.fn();
  const remove = vi.fn();
  const texts: Record<string, string> = {
    delete_confirm: 'own {from} {to}', delete_confirm_person: 'of {name} {from} {to}',
  };

  const absence = (personKey: string, name1: string): AbsenceModel => ({
    ...new AbsenceModel('scs'), okey: 'a1', personKey, fromDate: '20270103', toDate: '20270110',
    person: { key: personKey, name1, name2: 'Muster', modelType: 'person' } as AvatarInfo,
  });
  const question = () => createAlert.mock.lastCall?.[0].message as string;

  beforeEach(() => {
    vi.clearAllMocks();
    createAlert.mockResolvedValue({ present: async () => undefined, onWillDismiss: async () => ({ role: 'cancel' }), onDidDismiss: async () => ({ role: 'cancel' }) });
    TestBed.configureTestingModule({ providers: [
      { provide: AppStore, useValue: { currentUser: signal({ personKey: 'me', roles: { privileged: true } } as UserModel), tenantId: () => 'scs' } },
      { provide: I18nService, useValue: { translateAll: (keys: object) => Object.fromEntries(Object.keys(keys).map((k) => [k, () => texts[k] ?? k])) } },
      { provide: AbsenceService, useValue: { today: signal('20270103'), listOfPerson: vi.fn(), delete: remove } },
      { provide: ModalController, useValue: {} },
      { provide: ToastController, useValue: {} },
      { provide: AlertController, useValue: { create: createAlert } },
    ] });
  });

  it('names nobody for one\'s own absence', async () => {
    await TestBed.inject(AbsenceStore).remove(absence('Me', 'Eva'));
    expect(question()).toBe('own 03.01.2027 10.01.2027');
    expect(remove).not.toHaveBeenCalled();
  });

  it('names the person otherwise, as text and not as HTML', async () => {
    await TestBed.inject(AbsenceStore).remove(absence('p2', '<img src=x>'));
    expect(question()).toContain('of &lt;img src=x&gt; Muster');
    expect(question()).not.toContain('<');
  });
});
