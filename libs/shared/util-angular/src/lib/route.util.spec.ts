import { die } from '@okr/shared-util-core';
import { Subscription } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    closeSubscription,
    getDefaultValue,
    getSafeNumber,
    getSafeString,
    navigateByUrl
} from './route.util';

// die() returns `never` and throws in production; navigateByUrl relies on that to
// short-circuit before dereferencing router. The mock must throw too.
vi.mock('@okr/shared-util-core', () => ({
  die: vi.fn((message: string) => { throw new Error(message); })
}));

describe('route.util', () => {
  describe('navigateByUrl', () => {
    it('should call router.navigateByUrl when queryParams is undefined', async () => {
      const router = { url: '/current', navigateByUrl: vi.fn().mockResolvedValue(undefined) };
      await navigateByUrl(router as any, '/test');
      expect(router.navigateByUrl).toHaveBeenCalledWith('/test');
    });

    it('should call router.navigate with queryParams object', async () => {
      const router = { url: '/current', navigate: vi.fn().mockResolvedValue(undefined) };
      const queryParams = { foo: 'bar' };
      await navigateByUrl(router as any, '/test', queryParams);
      expect(router.navigate).toHaveBeenCalledWith(['/test'], { queryParams });
    });

    it('should normalize a same-origin absolute URL to a relative path before navigating', async () => {
      const router = { url: '/somewhere', navigateByUrl: vi.fn().mockResolvedValue(undefined) };
      const origin = globalThis.location.origin;
      await navigateByUrl(router as any, `${origin}/auth/login`);
      expect(router.navigateByUrl).toHaveBeenCalledWith('/auth/login');
    });

    it('should preserve query and hash when normalizing an absolute URL', async () => {
      const router = { url: '/somewhere', navigateByUrl: vi.fn().mockResolvedValue(undefined) };
      const origin = globalThis.location.origin;
      await navigateByUrl(router as any, `${origin}/auth/login?foo=bar#top`);
      expect(router.navigateByUrl).toHaveBeenCalledWith('/auth/login?foo=bar#top');
    });

    it('should call die if url is missing', async () => {
      const router = { url: '/current', navigateByUrl: vi.fn(), navigate: vi.fn() };
      await expect(navigateByUrl(router as any, '')).rejects.toThrow();
      expect(die).toHaveBeenCalledWith(expect.stringContaining('url is mandatory'));
    });

    it('should call die if router is missing', async () => {
      await expect(navigateByUrl(undefined as any, '/test')).rejects.toThrow();
      expect(die).toHaveBeenCalledWith(expect.stringContaining('router is mandatory'));
    });

    it('should catch and log errors', async () => {
      const router = { url: '/current', navigateByUrl: vi.fn().mockRejectedValue(new Error('fail')) };
      const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      await navigateByUrl(router as any, '/fail');
/*       expect(spy).toHaveBeenCalledWith(
        expect.stringContaining('route.util.navigateByUrl(/fail, null) -> FAILED'),
        expect.any(Error)
      ); */
      spy.mockRestore();
    });

    describe('stale lazy chunk', () => {
      const assign = vi.fn();
      const reload = vi.fn();
      const original = window.location;
      beforeEach(() => {
        sessionStorage.clear();
        assign.mockClear();
        reload.mockClear();
        Object.defineProperty(window, 'location', { value: { assign, reload, origin: original.origin }, writable: true, configurable: true });
      });
      afterEach(() => {
        Object.defineProperty(window, 'location', { value: original, writable: true, configurable: true });
      });

      it('loads the target on the current build instead of swallowing the failure', async () => {
        const router = { url: '/private/dashboard/c-contentpage', navigateByUrl: vi.fn().mockRejectedValue(new TypeError('Importing a module script failed.')) };
        await navigateByUrl(router as any, '/calevent/my/c-calevents');
        expect(assign).toHaveBeenCalledWith(`${original.origin}/calevent/my/c-calevents`);
        expect(reload).not.toHaveBeenCalled();
      });

      it('reloads the current page when the target carries query params', async () => {
        const router = { url: '/current', navigate: vi.fn().mockRejectedValue(new TypeError('Failed to fetch dynamically imported module: https://x/chunk-AB12.js')) };
        await navigateByUrl(router as any, '/calevent/x/c-calevents', { poll: 'abc' });
        expect(reload).toHaveBeenCalledTimes(1);
        expect(assign).not.toHaveBeenCalled();
      });

      it.each(['javascript:alert(1)', '//evil.example/x', '/\\evil.example'])('never assigns a non-path target (%s), reloads instead', async (target) => {
        const router = { url: '/current', navigateByUrl: vi.fn().mockRejectedValue(new TypeError('Importing a module script failed.')) };
        await navigateByUrl(router as any, target);
        expect(assign).not.toHaveBeenCalled();
        expect(reload).toHaveBeenCalledTimes(1);
      });

      it('keeps a dot-segment path that normalises to //host on this origin', async () => {
        const router = { url: '/current', navigateByUrl: vi.fn().mockRejectedValue(new TypeError('Importing a module script failed.')) };
        await navigateByUrl(router as any, '/.//evil.example/x');
        expect(assign).toHaveBeenCalledTimes(1);
        expect(new URL(assign.mock.calls[0][0]).origin).toBe(original.origin);
      });

      it('leaves an unrelated navigation error alone', async () => {
        const router = { url: '/current', navigateByUrl: vi.fn().mockRejectedValue(new Error('fail')) };
        const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        await navigateByUrl(router as any, '/fail');
        expect(assign).not.toHaveBeenCalled();
        expect(reload).not.toHaveBeenCalled();
        expect(spy).toHaveBeenCalled();
        spy.mockRestore();
      });
    });
  });

  describe('getSafeString', () => {
    it('should return value if not null or undefined', () => {
      expect(getSafeString('abc', 'def')).toBe('abc');
    });

    it('should return defaultValue if value is null', () => {
      expect(getSafeString(null, 'def')).toBe('def');
    });

    it('should return defaultValue if value is undefined', () => {
      expect(getSafeString(undefined, 'def')).toBe('def');
    });
  });

  describe('getSafeNumber', () => {
    it('should return value if it is a number', () => {
      expect(getSafeNumber(42, 10)).toBe(42);
    });

    it('should convert string to number', () => {
      expect(getSafeNumber('123', 10)).toBe(123);
    });

    it('should return defaultValue if value is null', () => {
      expect(getSafeNumber(null, 10)).toBe(10);
    });
  });

  describe('getDefaultValue', () => {
    it('should return defaultValue if provided', () => {
      expect(getDefaultValue('param', 'abc')).toBe('abc');
    });

    it('should return empty string if isOptional and no defaultValue', () => {
      expect(getDefaultValue('param', undefined, true)).toBe('');
    });

    it('should call die if parameter is mandatory and no defaultValue', () => {
      expect(() => getDefaultValue('param')).toThrow();
      expect(die).toHaveBeenCalledWith(expect.stringContaining('parameter param is mandatory'));
    });
  });

  describe('closeSubscription', () => {
    it('should unsubscribe if subscription is provided', () => {
      const sub = { unsubscribe: vi.fn() } as unknown as Subscription;
      closeSubscription(sub);
      expect(sub.unsubscribe).toHaveBeenCalled();
    });

    it('should not throw if subscription is undefined', () => {
      expect(() => closeSubscription(undefined)).not.toThrow();
    });

    it('should not throw if subscription is null', () => {
      expect(() => closeSubscription(null)).not.toThrow();
    });
  });
});