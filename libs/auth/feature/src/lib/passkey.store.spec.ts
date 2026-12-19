import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActionSheetController, AlertController, ToastController } from '@ionic/angular';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ confirm: vi.fn(), showToast: vi.fn(), log: [] as string[] }));
vi.mock('@okr/shared-util-angular', () => ({
  confirm: h.confirm, showToast: h.showToast, createActionSheetButton: vi.fn(), createActionSheetOptions: vi.fn(), okrPrompt: vi.fn(),
}));
vi.mock('@okr/auth-data-access', () => ({ PasskeyService: class PasskeyService {} }));
vi.mock('@okr/shared-feature', () => ({ AppStore: class AppStore {} }));
vi.mock('@okr/shared-i18n', () => ({ I18nService: class I18nService {} }));
vi.mock('./step-up-runner.service', () => ({ StepUpRunner: class StepUpRunner {} }));

import { PasskeyService } from '@okr/auth-data-access';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { PasskeyStore } from './passkey.store';
import { StepUpRunner } from './step-up-runner.service';

const OPTIONS = { challengeId: 'c1' };

describe('PasskeyStore.add', () => {
  const prepareRegistration = vi.fn();
  const register = vi.fn();
  const run = vi.fn();
  let store: InstanceType<typeof PasskeyStore>;

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    h.log = [];
    h.confirm.mockReset().mockImplementation(async () => { h.log.push('ask'); return true; });
    h.showToast.mockReset();
    prepareRegistration.mockReset().mockImplementation(async () => { h.log.push('options'); return OPTIONS; });
    register.mockReset().mockImplementation(async () => { h.log.push('register'); });
    run.mockReset().mockImplementation((call: () => Promise<unknown>) => call());
    TestBed.configureTestingModule({ providers: [
      PasskeyStore,
      { provide: AppStore, useValue: {} },
      { provide: PasskeyService, useValue: { prepareRegistration, register, list: vi.fn().mockResolvedValue([]) } },
      { provide: I18nService, useValue: { translateAll: (keys: Record<string, string>) => Object.fromEntries(Object.keys(keys).map((k) => [k, signal(k)])) } },
      { provide: StepUpRunner, useValue: { run } },
      { provide: AlertController, useValue: {} },
      { provide: ToastController, useValue: {} },
      { provide: ActionSheetController, useValue: {} },
    ] });
    store = TestBed.inject(PasskeyStore);
  });

  const addedOnce = (): void => {
    expect(register).toHaveBeenCalledTimes(1);
    expect(register).toHaveBeenCalledWith(OPTIONS);
  };

  it('the quiet preparation never opens the dialog, not even when the server asks for a fresh sign-in', async () => {
    prepareRegistration.mockRejectedValue(new Error('reauth-required'));
    await store.prepareAdd();
    expect(run).not.toHaveBeenCalled();
    expect(h.showToast).not.toHaveBeenCalled();
  });

  it('uses the prepared options right in the tap', async () => {
    await store.prepareAdd();
    await store.add();
    addedOnce();
    expect(run).not.toHaveBeenCalled();
    expect(h.confirm).not.toHaveBeenCalled();
  });

  it('fetches the options after the tap and goes on when the server does not ask', async () => {
    await store.add();
    addedOnce();
    expect(run).toHaveBeenCalledTimes(1);
    expect(h.confirm).not.toHaveBeenCalled();
  });

  const confirmedRun = async (call: () => Promise<unknown>): Promise<unknown> => {
    await call().catch(() => undefined);
    return call();
  };

  it('asks for another tap after the dialog, then creates the passkey', async () => {
    prepareRegistration.mockRejectedValueOnce(new Error('reauth-required'));
    run.mockImplementation(confirmedRun);
    await store.add();
    addedOnce();
    expect(h.log.slice(0, 3)).toEqual(['options', 'ask', 'register']);
    expect(h.confirm.mock.calls[0].slice(1)).toEqual(['passkey_confirmed', 'ok', 'cancel', true]);
  });

  it('is silent when the second tap is refused', async () => {
    prepareRegistration.mockRejectedValueOnce(new Error('reauth-required'));
    run.mockImplementation(confirmedRun);
    h.confirm.mockResolvedValue(false);
    await store.add();
    expect(register).not.toHaveBeenCalled();
    expect(h.showToast).not.toHaveBeenCalled();
  });

  it('is silent when the dialog is cancelled', async () => {
    run.mockResolvedValue(undefined);
    await store.add();
    expect(register).not.toHaveBeenCalled();
    expect(h.showToast).not.toHaveBeenCalled();
  });
});
