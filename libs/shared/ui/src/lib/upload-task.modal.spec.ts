import { beforeEach, describe, expect, it, vi } from 'vitest';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ModalController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import type { UploadEntry } from '@okr/shared-util-angular';

/** A fake firebase UploadTask: the test drives the callbacks registered through on(). */
interface FakeTask {
  cancel: ReturnType<typeof vi.fn>;
  snapshot: { ref: object };
  progress(transferred: number, total: number): void;
  fail(code: string): void;
  succeed(): void;
}

const tasks: FakeTask[] = [];

vi.mock('@okr/shared-config', () => ({
  attestAppCheck: vi.fn(async () => undefined),
  uploadToFirebaseStorage: vi.fn(() => {
    let next: (s: unknown) => void = () => undefined;
    let err: (e: unknown) => void = () => undefined;
    let done: () => void = () => undefined;
    const task: FakeTask & { on: unknown } = {
      cancel: vi.fn(),
      snapshot: { ref: {} },
      on: (_event: string, n: typeof next, e: typeof err, d: typeof done) => { next = n; err = e; done = d; },
      progress: (transferred, total) => next({ bytesTransferred: transferred, totalBytes: total, state: 'running' }),
      fail: (code) => err({ code, message: code }),
      succeed: () => done(),
    };
    tasks.push(task);
    return Promise.resolve({ task });
  }),
}));
vi.mock('@sentry/angular', () => ({ captureMessage: vi.fn() }));
import { captureMessage } from '@sentry/angular';
vi.mock('firebase/storage', () => ({ getDownloadURL: vi.fn() }));

import { UploadTaskModal } from './upload-task.modal';

/** let promise chains (getDownloadURL, attestAppCheck) settle */
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const file = (name: string, size: number) => ({ name, size, type: 'image/jpeg' }) as File;

async function setup(count: number) {
  tasks.length = 0;
  const dismiss = vi.fn(async () => true);
  TestBed.configureTestingModule({
    providers: [
      { provide: ModalController, useValue: { dismiss } },
      {
        provide: I18nService,
        useValue: {
          translateAll: (keys: Record<string, string>) =>
            Object.fromEntries(Object.entries(keys).map(([k, v]) => [k, signal(v)])),
        },
      },
    ],
  });
  // Vitest runs without the Angular compiler transform, so signal inputs cannot be bound through a
  // fixture: build the component in an injection context and replace its input signals.
  const cmp = TestBed.runInInjectionContext(() => new UploadTaskModal());
  const uploads: UploadEntry[] = Array.from({ length: count }, (_, i) => ({
    file: file(`f${i + 1}.jpg`, 100 * (i + 1)), fullPath: `t/f${i + 1}.jpg`, bucket: 'private',
  }) as UploadEntry);
  Object.assign(cmp, { uploads: signal(uploads), title: signal('Upload') });
  cmp.ngOnInit();
  await flush(); // the Storage SDK and each upload task arrive asynchronously
  const api = cmp as unknown as {
    overall(): number; failed(): number[]; showOverall(): boolean;
    reasonLabel(index: number): string;
  };
  return { cmp, api, dismiss };
}

describe('UploadTaskModal', () => {
  beforeEach(() => TestBed.resetTestingModule());

  it('dismisses once with all urls when every file succeeds', async () => {
    const { dismiss } = await setup(3);
    tasks.forEach((t) => t.succeed());
    await flush();
    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(dismiss).toHaveBeenCalledWith(['t/f1.jpg', 't/f2.jpg', 't/f3.jpg'], 'confirm');
  });

  it('stays open on a failure, shows the reason, and continueWithout hands back the rest', async () => {
    const { cmp, api, dismiss } = await setup(3);
    tasks[0].succeed();
    tasks[1].fail('storage/quota-exceeded'); // not retryable: fails at once
    tasks[2].succeed();
    await flush();
    expect(dismiss).not.toHaveBeenCalled();
    expect(api.failed()).toEqual([1]);
    expect(cmp.uploadStates()[1].reason).toBe('too_large');
    expect(api.reasonLabel(1)).toBe('@shared/ui.upload.reason_too_large');
    await cmp.continueWithout();
    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(dismiss).toHaveBeenCalledWith(['t/f1.jpg', undefined, 't/f3.jpg'], 'confirm');
  });

  it('retryOne restarts only the failed file and dismisses after its success', async () => {
    const { cmp, dismiss } = await setup(3);
    tasks[0].succeed();
    tasks[1].fail('storage/quota-exceeded');
    tasks[2].succeed();
    await flush();
    expect(tasks).toHaveLength(3);
    cmp.retryOne(1);
    await flush();
    expect(tasks).toHaveLength(4); // only file 2 was started again
    expect(dismiss).not.toHaveBeenCalled();
    tasks[3].succeed();
    await flush();
    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(dismiss).toHaveBeenCalledWith(['t/f1.jpg', 't/f2.jpg', 't/f3.jpg'], 'confirm');
  });

  it('cancel stops the running task, keeps finished files and ignores a late error', async () => {
    const { cmp, dismiss } = await setup(3);
    tasks[0].succeed();
    tasks[1].succeed();
    tasks[2].progress(50, 300);
    await flush();
    await cmp.cancel();
    expect(tasks[2].cancel).toHaveBeenCalled();
    expect(tasks[0].cancel).not.toHaveBeenCalled();
    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(dismiss).toHaveBeenCalledWith(['t/f1.jpg', 't/f2.jpg', undefined], 'confirm');
    const before = cmp.uploadStates()[2];
    vi.mocked(captureMessage).mockClear();
    tasks[2].fail('storage/canceled');
    await flush();
    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(captureMessage).not.toHaveBeenCalled();
    expect(cmp.uploadStates()[2]).toBe(before);
  });

  it('a backdrop / Escape / back dismissal runs the cancel path and closes once with the finished urls', async () => {
    const { cmp, dismiss } = await setup(2);
    tasks[0].succeed();
    tasks[1].progress(10, 200);
    await flush();
    expect(await cmp.canDismiss(undefined, 'backdrop')).toBe(false);
    await flush();
    expect(tasks[1].cancel).toHaveBeenCalled();
    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(dismiss).toHaveBeenCalledWith(['t/f1.jpg', undefined], 'confirm');
    // the modal's own dismissal is let through; a second attempt does not dismiss again
    expect(await cmp.canDismiss(['t/f1.jpg', undefined], 'confirm')).toBe(true);
    expect(await cmp.canDismiss(undefined, undefined)).toBe(false);
    await flush();
    expect(dismiss).toHaveBeenCalledTimes(1);
  });

  it('overall is the byte sum ratio and is hidden for a single file', async () => {
    const many = await setup(3);
    tasks[0].progress(100, 100);
    tasks[1].progress(50, 200);
    tasks[2].progress(0, 300);
    expect(many.api.overall()).toBeCloseTo(150 / 600);
    expect(many.api.showOverall()).toBe(true);

    TestBed.resetTestingModule();
    const one = await setup(1);
    tasks[0].progress(10, 100);
    expect(one.api.overall()).toBeCloseTo(0.1);
    expect(one.api.showOverall()).toBe(false);
  });
});
