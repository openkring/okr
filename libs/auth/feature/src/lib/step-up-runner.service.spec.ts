import { TestBed } from '@angular/core/testing';
import { ModalController } from '@ionic/angular';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./step-up.modal', () => ({ StepUpModal: class StepUpModal {} }));

import { StepUpRunner } from './step-up-runner.service';

const reauth = (): Error => Object.assign(new Error('reauth-required'), { code: 'functions/failed-precondition' });

describe('StepUpRunner', () => {
  const create = vi.fn();
  let close: (role: string) => void;
  let runner: StepUpRunner;

  beforeEach(() => {
    create.mockReset();
    create.mockImplementation(async () => {
      const dismissed = new Promise<{ role: string }>((resolve) => { close = (role): void => resolve({ role }); });
      return { present: vi.fn().mockResolvedValue(undefined), onDidDismiss: () => dismissed };
    });
    TestBed.configureTestingModule({ providers: [{ provide: ModalController, useValue: { create } }] });
    runner = TestBed.inject(StepUpRunner);
  });

  const dialogOpen = (): Promise<void> => vi.waitFor(() => expect(create).toHaveBeenCalled());

  it('passes a success through without a dialog', async () => {
    const call = vi.fn().mockResolvedValue('a');
    expect(await runner.run(call)).toBe('a');
    expect(call).toHaveBeenCalledTimes(1);
    expect(create).not.toHaveBeenCalled();
  });

  it('asks and repeats the call once', async () => {
    const call = vi.fn().mockRejectedValueOnce(reauth()).mockResolvedValue('b');
    const result = runner.run(call);
    await dialogOpen();
    expect(call).toHaveBeenCalledTimes(1);
    close('confirm');
    expect(await result).toBe('b');
    expect(call).toHaveBeenCalledTimes(2);
  });

  it.each(['cancel', 'backdrop', 'gesture'])('answers undefined when the dialog is closed (%s)', async (role) => {
    const call = vi.fn().mockRejectedValue(reauth());
    const result = runner.run(call);
    await dialogOpen();
    close(role);
    expect(await result).toBeUndefined();
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('throws when the server asks again after confirming, without a second dialog', async () => {
    const call = vi.fn().mockImplementation(async () => { throw reauth(); });
    const result = runner.run(call);
    const refused = expect(result).rejects.toThrow('reauth-required');
    await dialogOpen();
    close('confirm');
    await refused;
    expect(call).toHaveBeenCalledTimes(2);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('passes any other error through', async () => {
    const noPasskey = Object.assign(new Error('no-passkey'), { code: 'functions/failed-precondition' });
    await expect(runner.run(() => Promise.reject(noPasskey))).rejects.toBe(noPasskey);
    expect(create).not.toHaveBeenCalled();
  });

  it('shares one dialog between two calls', async () => {
    const a = vi.fn().mockRejectedValueOnce(reauth()).mockResolvedValue('a');
    const b = vi.fn().mockRejectedValueOnce(reauth()).mockResolvedValue('b');
    const both = Promise.all([runner.run(a), runner.run(b)]);
    await dialogOpen();
    close('confirm');
    expect(await both).toEqual(['a', 'b']);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('repeats a slower call without a dialog when the person confirmed meanwhile', async () => {
    let refuseSlow: (error: Error) => void = () => undefined;
    const slow = vi.fn().mockImplementationOnce(() => new Promise((_, reject) => { refuseSlow = reject; })).mockResolvedValue('slow');
    const slowResult = runner.run(slow);
    const fast = runner.run(vi.fn().mockRejectedValueOnce(reauth()).mockResolvedValue('fast'));
    await dialogOpen();
    close('confirm');
    expect(await fast).toBe('fast');
    refuseSlow(reauth());
    expect(await slowResult).toBe('slow');
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('answers undefined to both calls when the shared dialog is cancelled', async () => {
    const a = vi.fn().mockRejectedValue(reauth());
    const b = vi.fn().mockRejectedValue(reauth());
    const both = Promise.all([runner.run(a), runner.run(b)]);
    await dialogOpen();
    close('cancel');
    expect(await both).toEqual([undefined, undefined]);
    expect(create).toHaveBeenCalledTimes(1);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
  });

  it('opens a new dialog after a cancel', async () => {
    const first = runner.run(vi.fn().mockRejectedValue(reauth()));
    await dialogOpen();
    close('cancel');
    expect(await first).toBeUndefined();
    const second = runner.run(vi.fn().mockRejectedValueOnce(reauth()).mockResolvedValue('x'));
    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    close('confirm');
    expect(await second).toBe('x');
  });

  it.each(['create', 'present'])('rejects when the dialog cannot open (%s), and the next run works', async (step) => {
    const broken = new Error('no dialog');
    if (step === 'create') create.mockRejectedValueOnce(broken);
    else create.mockResolvedValueOnce({ present: vi.fn().mockRejectedValue(broken), onDidDismiss: vi.fn() });
    const call = vi.fn().mockRejectedValue(reauth());
    await expect(runner.run(call)).rejects.toBe(broken);
    expect(call).toHaveBeenCalledTimes(1);
    const next = runner.run(vi.fn().mockRejectedValueOnce(reauth()).mockResolvedValue('x'));
    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    close('confirm');
    expect(await next).toBe('x');
  });

  it('takes only calls whose success differs from a cancel (checked by tsc)', async () => {
    const nothing = async (): Promise<void> => undefined;
    const maybe = async (): Promise<string | undefined> => undefined;
    // @ts-expect-error a Promise<void> cannot tell success from cancel
    await runner.run(nothing);
    // @ts-expect-error neither can a result that may be undefined
    await runner.run(maybe);
    expect(await runner.run(async () => null)).toBeNull();
  });

  it('asks again for a later action', async () => {
    for (let i = 1; i <= 2; i++) {
      const result = runner.run(vi.fn().mockRejectedValueOnce(reauth()).mockResolvedValue(i));
      await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(i));
      close('confirm');
      expect(await result).toBe(i);
    }
  });
});
