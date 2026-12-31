import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { APP_BASE_HREF, BrowserPlatformLocation, PlatformLocation } from '@angular/common';
import { NavigationError, provideRouter, Router } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HISTORY_QUOTA_MAX_WAIT_MS, HISTORY_QUOTA_PROBE_MS, installHistoryQuotaRetry, isHistoryQuotaError } from './history-quota.util';

@Component({ selector: 'okr-test-empty', template: '' })
class Empty {}

const quotaError = (method: string) => new DOMException(`Attempt to use history.${method}() more than 100 times per 10 seconds`, 'SecurityError');

describe('isHistoryQuotaError', () => {
  it('recognises both WebKit messages and nothing else', () => {
    expect(isHistoryQuotaError(quotaError('pushState'))).toBe(true);
    expect(isHistoryQuotaError(quotaError('replaceState'))).toBe(true);
    expect(isHistoryQuotaError(new DOMException('The operation is insecure.', 'SecurityError'))).toBe(false);
    expect(isHistoryQuotaError(undefined)).toBe(false);
  });
});

// The real router on the real (jsdom) history: the point is how Angular reports a refused call.
describe('installHistoryQuotaRetry', () => {
  let router: Router;
  let refused: boolean;

  beforeEach(async () => {
    try { TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting()); } catch { /* already initialised */ }
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideRouter(['start', 'a', 'b'].map((path) => ({ path, component: Empty }))),
        { provide: PlatformLocation, useClass: BrowserPlatformLocation }, // the test module brings a mock
        { provide: APP_BASE_HREF, useValue: '/' },
      ],
    });
    refused = false;
    for (const method of ['pushState', 'replaceState'] as const) {
      const original = History.prototype[method];
      vi.spyOn(globalThis.history, method).mockImplementation(function (this: History, ...args) {
        if (refused) throw quotaError(method);
        original.apply(globalThis.history, args);
      });
    }
    router = TestBed.inject(Router);
    await router.navigateByUrl('/start');
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('documents the bug: without it the navigation rejects and the router emits no NavigationError', async () => {
    const errors: unknown[] = [];
    router.events.subscribe((e) => { if (e instanceof NavigationError) errors.push(e); });
    refused = true;
    await expect(router.navigateByUrl('/a')).rejects.toThrow('history.pushState() more than 100 times');
    expect(router.url).toBe('/start');
    expect(errors).toEqual([]);
  });

  it('repeats the navigation once the browser accepts history calls again', async () => {
    installHistoryQuotaRetry(router);
    refused = true;
    const result = router.navigate(['/a'], { queryParams: { x: 1 } });
    await vi.advanceTimersByTimeAsync(HISTORY_QUOTA_PROBE_MS * 3);
    expect(router.url).toBe('/start');

    refused = false;
    await vi.advanceTimersByTimeAsync(HISTORY_QUOTA_PROBE_MS);
    await expect(result).resolves.toBe(true);
    expect(router.url).toBe('/a?x=1');
    expect(globalThis.location.pathname).toBe('/a');
  });

  it('drops the waiting navigation when another one starts', async () => {
    installHistoryQuotaRetry(router);
    refused = true;
    const first = router.navigateByUrl('/a');
    await vi.advanceTimersByTimeAsync(HISTORY_QUOTA_PROBE_MS);
    const second = router.navigateByUrl('/b');
    await vi.advanceTimersByTimeAsync(0);
    refused = false;
    await vi.advanceTimersByTimeAsync(HISTORY_QUOTA_PROBE_MS * 2);
    await expect(first).resolves.toBe(false);
    await expect(second).resolves.toBe(true);
    expect(router.url).toBe('/b');
  });

  it('reports the error when the browser keeps refusing', async () => {
    installHistoryQuotaRetry(router);
    refused = true;
    const result = expect(router.navigateByUrl('/a')).rejects.toThrow('more than 100 times');
    await vi.advanceTimersByTimeAsync(HISTORY_QUOTA_MAX_WAIT_MS + HISTORY_QUOTA_PROBE_MS);
    await result;
  });

  it('passes any other failure on at once', async () => {
    installHistoryQuotaRetry(router);
    await expect(router.navigateByUrl('/missing')).rejects.toThrow();
  });
});
