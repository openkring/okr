import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  order: [] as string[],
  currentUser: { uid: 'u1' } as unknown,
  callable: vi.fn(),
  native: false,
  browserOpen: vi.fn(),
}));

vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => m.native } }));
vi.mock('@capacitor/browser', () => ({ Browser: { open: (...a: unknown[]) => m.browserOpen(...a) } }));

vi.mock('@okr/shared-config', () => ({ activeFirebaseApp: vi.fn(() => 'app') }));
vi.mock('firebase/auth', () => ({ getAuth: vi.fn(() => ({ currentUser: m.currentUser })) }));
vi.mock('firebase/functions', () => ({
  getFunctions: vi.fn(() => 'functions'),
  httpsCallable: vi.fn(() => m.callable),
}));

import { DonorReceiptEntry } from '@okr/finance-booking-util';

import { DonorReceiptService } from './donor-receipt.service';

const entry: DonorReceiptEntry = { actionId: 'gss-spende-receipt', year: 2025, totalRappen: 10000, provisional: false };
const URL = 'https://example.test/receipt.pdf';

describe('DonorReceiptService', () => {
  let service: DonorReceiptService;
  let win: { opener: unknown; location: { href: string }; close: ReturnType<typeof vi.fn> };
  let openSpy: ReturnType<typeof vi.fn>;
  let assignSpy: ReturnType<typeof vi.fn>;
  const originalLocation = window.location;

  beforeEach(() => {
    m.order.length = 0;
    m.currentUser = { uid: 'u1' };
    m.callable.mockReset();
    m.native = false;
    m.browserOpen.mockReset();
    win = { opener: 'x', location: { href: '' }, close: vi.fn() };
    openSpy = vi.fn(() => { m.order.push('open'); return win; });
    vi.stubGlobal('open', openSpy);
    assignSpy = vi.fn();
    Object.defineProperty(window, 'location', { configurable: true, value: { ...originalLocation, assign: assignSpy } });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    service = new DonorReceiptService();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
    vi.restoreAllMocks();
  });

  describe('summary', () => {
    it('returns [] without calling the callable when signed out', async () => {
      m.currentUser = null;
      expect(await service.summary()).toEqual([]);
      expect(m.callable).not.toHaveBeenCalled();
    });

    it('asks for every generateDocument action and sorts newest year first', async () => {
      m.callable.mockResolvedValue({ data: { years: [
        { year: 2024, totalRappen: 100, provisional: false },
        { year: 2026, totalRappen: 50, provisional: true },
      ] } });
      const result = await service.summary();
      expect(m.callable).toHaveBeenCalledWith({ mode: 'summary', actionId: 'gss-spende-receipt' });
      expect(result.map((e) => e.year)).toEqual([2026, 2024]);
    });

    it('returns [] on any error', async () => {
      m.callable.mockRejectedValue(new Error('boom'));
      expect(await service.summary()).toEqual([]);
    });
  });

  describe('download', () => {
    it('opens the window before calling the callable, then navigates it', async () => {
      m.callable.mockImplementation(async () => { m.order.push('call'); return { data: { url: URL } }; });
      expect(await service.download(entry)).toBe('ok');
      expect(m.order).toEqual(['open', 'call']);
      expect(openSpy).toHaveBeenCalledWith('', '_blank');
      expect(m.callable).toHaveBeenCalledWith({ mode: 'render', actionId: 'gss-spende-receipt', year: 2025 });
      expect(win.location.href).toBe(URL);
      expect(win.opener).toBeNull();
      expect(assignSpy).not.toHaveBeenCalled();
    });

    it('opens the in-app browser on native without opening a window', async () => {
      m.native = true;
      m.callable.mockResolvedValue({ data: { url: URL } });
      expect(await service.download(entry)).toBe('ok');
      expect(openSpy).not.toHaveBeenCalled();
      expect(m.browserOpen).toHaveBeenCalledWith({ url: URL });
      expect(assignSpy).not.toHaveBeenCalled();
    });

    it('opens the window synchronously, before download() yields', () => {
      m.callable.mockResolvedValue({ data: { url: URL } });
      void service.download(entry);
      expect(openSpy).toHaveBeenCalledTimes(1);
    });

    it('falls back to location.assign when the popup is blocked', async () => {
      openSpy.mockReturnValue(null);
      m.callable.mockResolvedValue({ data: { url: URL } });
      expect(await service.download(entry)).toBe('ok');
      expect(m.callable).toHaveBeenCalled();
      expect(assignSpy).toHaveBeenCalledWith(URL);
    });

    it('closes the window and maps a missing address to no-address', async () => {
      m.callable.mockRejectedValue({ code: 'functions/failed-precondition', details: { reason: 'no-address' } });
      expect(await service.download(entry)).toBe('no-address');
      expect(win.close).toHaveBeenCalled();
    });

    it('closes the window and maps a missing person to failed', async () => {
      m.callable.mockRejectedValue({ code: 'functions/failed-precondition', details: { reason: 'no-person' } });
      expect(await service.download(entry)).toBe('failed');
      expect(win.close).toHaveBeenCalled();
    });

    it('returns failed without throwing when the popup was blocked and the call fails', async () => {
      openSpy.mockReturnValue(null);
      m.callable.mockRejectedValue(new Error('network'));
      expect(await service.download(entry)).toBe('failed');
      expect(assignSpy).not.toHaveBeenCalled();
    });

    it('returns failed on native when the call fails, without opening the browser', async () => {
      m.native = true;
      m.callable.mockRejectedValue(new Error('network'));
      expect(await service.download(entry)).toBe('failed');
      expect(m.browserOpen).not.toHaveBeenCalled();
    });
  });
});
