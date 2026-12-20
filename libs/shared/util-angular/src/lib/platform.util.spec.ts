import { afterEach, describe, expect, it, vi } from 'vitest';

const isNativeMock = vi.hoisted(() => vi.fn(() => false));
const platformMock = vi.hoisted(() => vi.fn(() => 'web'));
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: isNativeMock, getPlatform: platformMock } }));

const { ensureNativeMapTransparency, isEnterToSendDevice, unregisterServiceWorkersOnNative, whenIonPageEntered } = await import('./platform.util');

function stubRegistrations(count: number) {
  const unregister = vi.fn().mockResolvedValue(true);
  const regs = Array.from({ length: count }, () => ({ unregister }));
  vi.stubGlobal('navigator', { ...navigator, serviceWorker: { getRegistrations: vi.fn().mockResolvedValue(regs) } });
  return unregister;
}

describe('unregisterServiceWorkersOnNative', () => {
  afterEach(() => { vi.unstubAllGlobals(); isNativeMock.mockReturnValue(false); });

  // A Phase 0 test install still has ngsw registered; disabling registration alone leaves it in control.
  it('unregisters existing workers on native', async () => {
    isNativeMock.mockReturnValue(true);
    const unregister = stubRegistrations(2);
    await expect(unregisterServiceWorkersOnNative()).resolves.toBe(2);
    expect(unregister).toHaveBeenCalledTimes(2);
  });

  it('leaves web registrations alone', async () => {
    const unregister = stubRegistrations(1);
    await expect(unregisterServiceWorkersOnNative()).resolves.toBe(0);
    expect(unregister).not.toHaveBeenCalled();
  });

  it('is a no-op without service worker support', async () => {
    isNativeMock.mockReturnValue(true);
    vi.stubGlobal('navigator', { ...navigator, serviceWorker: undefined });
    await expect(unregisterServiceWorkersOnNative()).resolves.toBe(0);
  });
});

// On Android the native map is drawn BENEATH the WebView; every ancestor of the map element must be
// transparent or the map shows white (@capacitor/google-maps README). Web and iOS need nothing.
describe('ensureNativeMapTransparency', () => {
  const styleEl = () => document.getElementById('okr-native-map-transparency');
  afterEach(() => { styleEl()?.remove(); platformMock.mockReturnValue('web'); });

  it('adds one global style on Android that clears the backgrounds above a map', () => {
    platformMock.mockReturnValue('android');
    ensureNativeMapTransparency();
    const css = styleEl()?.textContent ?? '';
    expect(css).toContain(':has(capacitor-google-map)');
    expect(css).toContain('--background: transparent');
  });

  it('adds it only once, however many maps are created', () => {
    platformMock.mockReturnValue('android');
    ensureNativeMapTransparency();
    ensureNativeMapTransparency();
    expect(document.querySelectorAll('#okr-native-map-transparency')).toHaveLength(1);
  });

  it('does nothing on web or iOS', () => {
    ensureNativeMapTransparency();
    platformMock.mockReturnValue('ios');
    ensureNativeMapTransparency();
    expect(styleEl()).toBeNull();
  });
});

describe('isEnterToSendDevice', () => {
  const device = (fine: boolean) => (q: string) => q === '(pointer: fine)' && fine;

  it('sends on Enter when the primary pointer is a mouse or trackpad', () => {
    expect(isEnterToSendDevice(device(true))).toBe(true);
  });

  // A touchscreen laptop also matches any-pointer:coarse, but its primary pointer stays fine.
  it('ignores a secondary touchscreen', () => {
    const touchLaptop = (q: string) => q === '(pointer: fine)' || q === '(any-pointer: coarse)';
    expect(isEnterToSendDevice(touchLaptop)).toBe(true);
  });

  it('keeps Enter a line break on phones and tablets', () => {
    expect(isEnterToSendDevice(device(false))).toBe(false);
  });

  it('keeps Enter a line break without matchMedia (SSR)', () => {
    expect(isEnterToSendDevice(null)).toBe(false);
  });
});

// The Google Maps plugin must not see the page's enter event before its native map exists (KRING-R).
describe('whenIonPageEntered', () => {
  function pageWithMap(): { page: HTMLElement; map: HTMLElement } {
    const page = document.createElement('div');
    page.className = 'ion-page';
    const map = document.createElement('div');
    page.appendChild(map);
    return { page, map };
  }

  async function isSettled(promise: Promise<void>): Promise<boolean> {
    let settled = false;
    void promise.then(() => { settled = true; });
    await new Promise((resolve) => setTimeout(resolve));
    return settled;
  }

  it('resolves at once without a page or on a page that is on screen', async () => {
    expect(await isSettled(whenIonPageEntered(document.createElement('div')))).toBe(true);
    expect(await isSettled(whenIonPageEntered(pageWithMap().map))).toBe(true);
  });

  it.each([
    ['waiting to enter', (page: HTMLElement) => page.classList.add('ion-page-invisible')],
    ['cached', (page: HTMLElement) => page.classList.add('ion-page-hidden')],
    ['in transition', (page: HTMLElement) => page.style.setProperty('pointer-events', 'none')],
  ])('waits for ionViewDidEnter on a page that is %s', async (_state, mark) => {
    const { page, map } = pageWithMap();
    mark(page);
    const entered = whenIonPageEntered(map);
    page.dispatchEvent(new CustomEvent('ionViewWillEnter'));
    expect(await isSettled(entered)).toBe(false);
    page.dispatchEvent(new CustomEvent('ionViewDidEnter'));
    expect(await isSettled(entered)).toBe(true);
  });
});
