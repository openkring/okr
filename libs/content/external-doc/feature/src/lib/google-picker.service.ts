import { Injectable } from '@angular/core';

/** Google's loader script; the Picker itself comes through `gapi.load('picker')`. No npm package (plan D4). */
export const GAPI_SCRIPT_URL = 'https://apis.google.com/js/api.js';

// The few parts of the global `gapi` / `google.picker` API this service touches (no @types package).
interface PickerDoc { id?: string }
interface PickerResponse { action?: string; docs?: PickerDoc[] }
interface PickerBuilder {
  setAppId(id: string): PickerBuilder;
  setDeveloperKey(key: string): PickerBuilder;
  setOAuthToken(token: string): PickerBuilder;
  setOrigin(origin: string): PickerBuilder;
  setLocale(locale: string): PickerBuilder;
  addView(view: string): PickerBuilder;
  setCallback(cb: (data: PickerResponse) => void): PickerBuilder;
  build(): { setVisible(v: boolean): void; dispose(): void };
}
interface GooglePickerNs {
  PickerBuilder: new () => PickerBuilder;
  ViewId: Record<'DOCUMENTS' | 'SPREADSHEETS' | 'PRESENTATIONS' | 'PDFS', string>;
  Action: Record<'PICKED' | 'CANCEL', string> & { ERROR?: string };
}
interface PickerGlobals {
  gapi?: { load(name: string, opts: { callback: () => void; onerror: () => void }): void };
  google?: { picker?: GooglePickerNs };
}

/** The Picker opened but reported an error (`Action.ERROR`), as opposed to a script that did not load. */
export class GooglePickerError extends Error {
  public constructor() {
    super('google picker error');
    this.name = 'GooglePickerError';
  }
}

/**
 * The Google Picker (Drive `drive.file` scope: the app sees only the files picked here). The loader script
 * is fetched the first time the user opens the picker, never at app start (lazy-loading skill: no library in
 * the eager bundle). The access token comes from the `pickerToken` op, lives in memory for this one picker
 * and is never logged or stored.
 */
@Injectable({ providedIn: 'root' })
export class GooglePickerService {
  private loading: Promise<GooglePickerNs> | undefined;

  /**
   * Opens the picker on Google Docs, Sheets, Slides and PDFs and resolves with the picked file, or
   * `undefined` when the user closes it. Rejects with `GooglePickerError` when the Picker reports an error,
   * and with a plain Error when the script cannot be loaded.
   */
  public async pick(accessToken: string, apiKey: string, appId: string, locale = 'de'): Promise<{ fileId: string } | undefined> {
    const picker = await this.load();
    return new Promise((resolve, reject) => {
      const instance = new picker.PickerBuilder()
        .setAppId(appId)
        .setDeveloperKey(apiKey)
        .setOAuthToken(accessToken)
        .setOrigin(globalThis.location.origin)
        .setLocale(locale)
        .addView(picker.ViewId.DOCUMENTS)
        .addView(picker.ViewId.SPREADSHEETS)
        .addView(picker.ViewId.PRESENTATIONS)
        .addView(picker.ViewId.PDFS)
        .setCallback((data) => {
          if (data.action === picker.Action.PICKED) {
            const fileId = data.docs?.[0]?.id;
            instance.dispose();
            resolve(fileId ? { fileId } : undefined);
          } else if (data.action === picker.Action.CANCEL) {
            instance.dispose();
            resolve(undefined);
          } else if (data.action === (picker.Action.ERROR ?? 'error')) {
            instance.dispose();
            reject(new GooglePickerError());
          }
          // any other action (`loaded`) leaves the Picker open
        })
        .build();
      instance.setVisible(true);
    });
  }

  /** Loads api.js once, then the `picker` module; a failed load is forgotten so the next click retries. */
  private load(): Promise<GooglePickerNs> {
    this.loading ??= loadPicker().catch((err: unknown) => {
      this.loading = undefined;
      throw err;
    });
    return this.loading;
  }
}

function loadPicker(): Promise<GooglePickerNs> {
  const g = globalThis as unknown as PickerGlobals;
  return loadScript().then(() => new Promise<GooglePickerNs>((resolve, reject) => {
    if (!g.gapi) {
      reject(new Error('gapi missing'));
      return;
    }
    g.gapi.load('picker', {
      callback: () => (g.google?.picker ? resolve(g.google.picker) : reject(new Error('google.picker missing'))),
      onerror: () => reject(new Error('picker module not loaded')),
    });
  }));
}

function loadScript(): Promise<void> {
  if ((globalThis as unknown as PickerGlobals).gapi) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = GAPI_SCRIPT_URL;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      script.remove();
      reject(new Error('api.js not loaded'));
    };
    document.head.appendChild(script);
  });
}
