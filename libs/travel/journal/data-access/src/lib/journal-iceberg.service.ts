import { Injectable } from '@angular/core';
import { IcebergsRes, IcebergSnapshot, parseStoredIcebergs } from '@okr/travel-journal-util';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { activeFirebaseApp } from '@okr/shared-config';

const STORED_KEY = 'okr.journal.icebergs.v2'; // the last snapshot received, for offline use (spec 2.122); v2 = USNIC resources
const ON_KEY = 'okr.journal.icebergsOn'; // the layer switch, per device like the base layer

/**
 * The «Eisberge» layer of the journal map (spec 2.122): `getIcebergs` returns the tenant's iceberg resources (USNIC
 * import, with their tracks). The device keeps the last answer (a few hundred KB), so the ship's iPad shows it at sea.
 */
@Injectable({ providedIn: 'root' })
export class JournalIcebergService {
  /** Calls `getIcebergs` and stores the answer on the device; throws offline or when the function fails. */
  public async fetch(tenantId: string): Promise<IcebergsRes> {
    const res = await httpsCallable<unknown, IcebergsRes>(getFunctions(activeFirebaseApp(), 'europe-west6'), 'getIcebergs')({ tenantId });
    this.store({ revisedAt: res.data.revisedAt, icebergs: res.data.icebergs });
    return res.data;
  }

  /** The last snapshot this device received, if any. */
  public stored(): IcebergSnapshot | undefined {
    try {
      return parseStoredIcebergs(localStorage.getItem(STORED_KEY));
    } catch {
      return undefined;
    }
  }

  public isOn(): boolean {
    try {
      return localStorage.getItem(ON_KEY) === '1';
    } catch {
      return false;
    }
  }

  public setOn(on: boolean): void {
    try {
      localStorage.setItem(ON_KEY, on ? '1' : '0');
    } catch {
      // storage unavailable (private mode): the switch lasts for this session
    }
  }

  private store(snapshot: IcebergSnapshot): void {
    try {
      localStorage.removeItem('okr.journal.icebergs'); // the BYU snapshot of the first version
      localStorage.setItem(STORED_KEY, JSON.stringify(snapshot));
    } catch {
      // storage unavailable: the layer still shows this session's answer
    }
  }
}
