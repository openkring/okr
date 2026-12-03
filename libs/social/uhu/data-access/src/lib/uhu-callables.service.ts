import { inject, Injectable } from '@angular/core';
import { connectFunctionsEmulator, getFunctions, httpsCallable } from 'firebase/functions';

import { ENV, activeFirebaseApp } from '@okr/shared-config';
import { UhuReportTarget, UhuRequestModel } from '@okr/shared-models';

/** `httpsCallable` wrappers of the UHU functions. Errors (HttpsError) propagate to the caller. */
@Injectable({ providedIn: 'root' })
export class UhuCallablesService {
  private readonly env = inject(ENV);

  private get functions() {
    const fns = getFunctions(activeFirebaseApp(), 'europe-west6');
    if (this.env.useEmulators) {
      try { connectFunctionsEmulator(fns, 'localhost', 5001); } catch { /* already connected */ }
    }
    return fns;
  }

  private async call<I, O>(name: string, payload: I): Promise<O> {
    const { data } = await httpsCallable<I, O>(this.functions, name)(payload);
    return data;
  }

  public sendRequest(request: UhuRequestModel): Promise<{ key: string } | { error: string }> {
    return this.call('sendUhuRequest', { ...request });
  }

  public accept(key: string): Promise<{ matrixRoomId: string }> {
    return this.call('acceptUhuRequest', { key });
  }

  public thank(key: string, note: string): Promise<{ ok: boolean }> {
    return this.call('thankUhuHelp', { key, note });
  }

  public rate(key: string, stars: number, text: string): Promise<{ ok: boolean }> {
    return this.call('rateUhuHelp', { key, stars, text });
  }

  public async isRated(key: string): Promise<boolean> {
    const state = await this.call<{ key: string }, { isRated: boolean }>('getUhuRequestState', { key });
    return state.isRated;
  }

  public moderate(input: { target: UhuReportTarget; targetKey: string; reportKey: string; action: 'hide' | 'dismiss' }): Promise<{ ok: boolean }> {
    return this.call('moderateUhu', input);
  }
}
