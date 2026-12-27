import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Guards patches/@capacitor__google-maps*.patch (KRING-R): fails when a plugin update drops the patch.
const { native, maps } = vi.hoisted(() => {
  const maps = new Set<string>();
  const onMap = () => vi.fn(async ({ id }: { id: string }) => {
    if (!maps.has(id)) throw new Error('Map not found for provided id.');
  });
  return {
    maps,
    native: {
      addListener: vi.fn(async () => ({ remove: vi.fn() })),
      create: vi.fn(async ({ id }: { id: string }) => { maps.add(id); }),
      destroy: vi.fn(async ({ id }: { id: string }) => { maps.delete(id); }),
      onDisplay: onMap(),
      onResize: onMap(),
    },
  };
});
vi.mock('@capacitor/core', () => ({
  Capacitor: { getPlatform: () => 'ios', isNativePlatform: () => true },
  registerPlugin: () => native,
}));

// the ES build is what the apps bundle and what is patched; the package name would load the CommonJS build here
const esBuild = '@capacitor/google-maps/dist/esm/map.js';
const { GoogleMap } = (await import(/* @vite-ignore */ esBuild)) as typeof import('@capacitor/google-maps');

describe('GoogleMap in a cached Ionic page', () => {
  let page: HTMLElement;
  let element: HTMLElement;
  let width: number;
  let resize: () => void;

  const create = () => GoogleMap.create({ id: 'm1', element, apiKey: 'k', config: { center: { lat: 0, lng: 0 }, zoom: 5 } });
  const enterPage = () => ['ionViewWillEnter', 'ionViewDidEnter'].forEach((name) => page.dispatchEvent(new CustomEvent(name)));

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    maps.clear();
    width = 300;
    vi.stubGlobal('ResizeObserver', class {
      public constructor(callback: () => void) { resize = callback; }
      public observe(): void { /* triggered by the test */ }
      public disconnect(): void { resize = () => undefined; }
    });
    page = document.createElement('div');
    page.className = 'ion-page';
    element = document.createElement('div');
    element.getBoundingClientRect = () => ({ x: 0, y: 0, width, height: 400 }) as DOMRect;
    page.appendChild(element);
  });

  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('shows the map again when its page comes back', async () => {
    const pending = create();
    await vi.advanceTimersByTimeAsync(200);
    await pending;
    enterPage();
    width = 500;
    resize();
    await vi.advanceTimersByTimeAsync(100);
    expect(native.onDisplay).toHaveBeenCalledTimes(2);
    expect(native.onResize).toHaveBeenCalledTimes(1);
  });

  it('leaves a destroyed map alone when the page comes back', async () => {
    const pending = create();
    await vi.advanceTimersByTimeAsync(200);
    const map = await pending;
    await map.destroy();
    enterPage();
    await vi.advanceTimersByTimeAsync(100);
    expect(native.onDisplay).not.toHaveBeenCalled();
  });

  it('leaves a map alone that is destroyed right after the page came back', async () => {
    const pending = create();
    await vi.advanceTimersByTimeAsync(200);
    const map = await pending;
    enterPage(); // the page reloads its content and so removes the old section
    await map.destroy();
    await vi.advanceTimersByTimeAsync(100);
    expect(native.onDisplay).not.toHaveBeenCalled();
  });

  it('does not call the native map before it exists', async () => {
    const pending = create();
    await vi.advanceTimersByTimeAsync(10);
    enterPage();
    width = 500;
    resize();
    await vi.advanceTimersByTimeAsync(110);
    expect(native.create).not.toHaveBeenCalled();
    expect(native.onDisplay).not.toHaveBeenCalled();
    expect(native.onResize).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    await pending;
  });
});
