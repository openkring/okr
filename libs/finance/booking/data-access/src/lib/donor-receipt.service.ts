import { Injectable } from '@angular/core';
import { Browser } from '@capacitor/browser';
import { Capacitor } from '@capacitor/core';
import { getAuth } from 'firebase/auth';
import { getFunctions, httpsCallable } from 'firebase/functions';

import { activeFirebaseApp } from '@okr/shared-config';

import {
  BOOKING_ACTIONS,
  DonorReceiptDownloadResult,
  DonorReceiptEntry,
  DonorReceiptRendered,
  DonorReceiptRequest,
  DonorReceiptSummary,
  donorReceiptErrorResult,
  toDonorReceiptEntries,
} from '@okr/finance-booking-util';

/**
 * Donor self-service for the Gönnerbestätigung (spec 1.210): lists the years a signed-in donor
 * can download a receipt for and renders one. All checks (person, books, posted bookings, address)
 * happen in the `getDonorReceipt` callable; the caller's person is never sent from here.
 */
@Injectable({ providedIn: 'root' })
export class DonorReceiptService {
  private call(request: DonorReceiptRequest) {
    return httpsCallable<DonorReceiptRequest, DonorReceiptSummary | DonorReceiptRendered>(
      getFunctions(activeFirebaseApp(), 'europe-west6'), 'getDonorReceipt')(request);
  }

  /** Receipt years over every `generateDocument` action, newest first; [] when signed out or on any error. */
  public async summary(): Promise<DonorReceiptEntry[]> {
    if (!getAuth(activeFirebaseApp()).currentUser) return [];
    try {
      const actionIds = BOOKING_ACTIONS.filter((a) => a.type === 'generateDocument').map((a) => a.id);
      const summaries = await Promise.all(actionIds.map(async (actionId) => {
        const res = await this.call({ mode: 'summary', actionId });
        return { actionId, years: (res.data as DonorReceiptSummary).years ?? [] };
      }));
      return toDonorReceiptEntries(summaries);
    } catch (error) {
      console.warn('DonorReceiptService.summary: failed', error);
      return [];
    }
  }

  /**
   * Renders the receipt and opens it. On the web the tab is opened synchronously before the first
   * await, so the browser treats it as part of the click (no popup blocker); if it is blocked anyway,
   * the receipt opens in the current tab instead. In the native shell there is no tab: the signed URL
   * opens in the in-app browser (same pattern as the contract-document button).
   */
  public async download(entry: DonorReceiptEntry): Promise<DonorReceiptDownloadResult> {
    const native = Capacitor.isNativePlatform();
    const win = native ? null : window.open('', '_blank');
    if (win) win.opener = null;
    try {
      const res = await this.call({ mode: 'render', actionId: entry.actionId, year: entry.year });
      const url = (res.data as DonorReceiptRendered).url;
      if (native) {
        await Browser.open({ url });
      } else if (win) {
        win.location.href = url;
      } else {
        window.location.assign(url);
      }
      return 'ok';
    } catch (error) {
      win?.close();
      console.warn('DonorReceiptService.download: failed', error);
      return donorReceiptErrorResult(error);
    }
  }
}
