import { ElementRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { StepUpService } from '@okr/auth-data-access';
import { I18nService } from '@okr/shared-i18n';

import { StepUpModal } from './step-up.modal';

/** The members the template uses. */
interface Dialog {
  credentials: { set(value: { password: string }): void; (): { password: string } };
  message(): string;
  isBusy(): boolean;
  isChecking(): boolean;
  hasPasskey(): boolean | undefined;
  hasPassword(): boolean;
  isImpossible(): boolean;
  confirmWithPassword(): Promise<void>;
  confirmWithPasskey(): Promise<void>;
  ngOnDestroy(): void;
}

const failure = (code: string, message = ''): Error => Object.assign(new Error(message), { code });

/** The logic of the dialog; it is not rendered here. Labels read as their key. */
describe('StepUpModal', () => {
  const service = { hasEmail: vi.fn(), hasPasskey: vi.fn(), withPassword: vi.fn(), withPasskey: vi.fn(), close: vi.fn() };
  const dismiss = vi.fn();

  beforeEach(() => {
    vi.resetAllMocks();
    service.hasEmail.mockReturnValue(true);
    service.hasPasskey.mockResolvedValue(true);
    service.withPassword.mockResolvedValue(undefined);
    service.withPasskey.mockResolvedValue(undefined);
    dismiss.mockResolvedValue(true);
  });

  afterEach(() => { vi.useRealTimers(); });

  const open = async (): Promise<Dialog> => {
    const overlay = Object.assign(document.createElement('ion-modal'), { dismiss });
    const host = overlay.appendChild(document.createElement('okr-step-up-modal'));
    TestBed.configureTestingModule({
      providers: [
        { provide: StepUpService, useValue: service },
        { provide: ElementRef, useValue: new ElementRef(host) },
        { provide: I18nService, useValue: { translateAll: (keys: object) => Object.fromEntries(Object.keys(keys).map((k) => [k, () => k])) } },
      ],
    });
    const dialog = TestBed.runInInjectionContext(() => new StepUpModal()) as unknown as Dialog;
    await vi.waitFor(() => expect(dialog.isChecking()).toBe(false));
    return dialog;
  };

  it('closes its own overlay with the role confirm after a success', async () => {
    const dialog = await open();
    dialog.credentials.set({ password: 'secret' });
    await dialog.confirmWithPassword();
    expect(service.withPassword).toHaveBeenCalledWith('secret');
    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(dismiss).toHaveBeenCalledWith(undefined, 'confirm');
  });

  it('says nothing when the passkey prompt was cancelled, and stays open', async () => {
    service.withPasskey.mockRejectedValue(new DOMException('x', 'NotAllowedError'));
    const dialog = await open();
    await dialog.confirmWithPasskey();
    expect(dialog.message()).toBe('');
    expect(dialog.isBusy()).toBe(false);
    expect(dismiss).not.toHaveBeenCalled();
  });

  it.each([
    ['functions/unauthenticated', 'step-up-failed', 'stepup_error_wrongPassword'],
    ['functions/unauthenticated', 'Unauthenticated', 'stepup_error_general'],
    ['functions/resource-exhausted', '', 'stepup_error_tooMany'],
    ['functions/internal', 'internal', 'stepup_error_network'],
    ['functions/permission-denied', '', 'stepup_error_notSelf'],
  ])('password refused with %s %s: shows %s and stays open', async (code, message, label) => {
    service.withPassword.mockRejectedValue(failure(code, message));
    const dialog = await open();
    await dialog.confirmWithPassword();
    expect(dialog.message()).toBe(label);
    expect(dialog.isBusy()).toBe(false);
    expect(dismiss).not.toHaveBeenCalled();
  });

  it('offers no password without an email, and points a refused passkey to no password', async () => {
    service.hasEmail.mockReturnValue(false);
    service.withPasskey.mockRejectedValue(failure('functions/unauthenticated', 'step-up-failed'));
    const dialog = await open();
    expect(dialog.hasPassword()).toBe(false);
    expect(dialog.isImpossible()).toBe(false);
    await dialog.confirmWithPasskey();
    expect(dialog.message()).toBe('stepup_error_general');
  });

  it('takes the password away when the server answers no-email', async () => {
    service.withPassword.mockRejectedValue(failure('functions/failed-precondition', 'no-email'));
    const dialog = await open();
    expect(dialog.hasPassword()).toBe(true);
    await dialog.confirmWithPassword();
    expect(dialog.hasPassword()).toBe(false);
    expect(dialog.message()).toBe('stepup_error_noPassword');
  });

  it('is impossible with neither email nor passkey', async () => {
    service.hasEmail.mockReturnValue(false);
    service.hasPasskey.mockResolvedValue(false);
    expect((await open()).isImpossible()).toBe(true);
  });

  it('names the network when there is no email and the passkey check got no answer', async () => {
    service.hasEmail.mockReturnValue(false);
    service.hasPasskey.mockRejectedValue(failure('functions/internal', 'internal'));
    const dialog = await open();
    expect(dialog.isImpossible()).toBe(false);
    expect(dialog.message()).toBe('stepup_error_network');
  });

  it('forgets the password and closes the service when it is left', async () => {
    const dialog = await open();
    dialog.credentials.set({ password: 'secret' });
    dialog.ngOnDestroy();
    expect(dialog.credentials()).toEqual({ password: '' });
    expect(service.close).toHaveBeenCalled();
  });
});
