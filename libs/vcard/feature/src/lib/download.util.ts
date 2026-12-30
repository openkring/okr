import { Capacitor } from '@capacitor/core';

import { downloadFromUrl, saveBlob } from '@okr/shared-util-angular';
import { VcardExportResponse } from '@okr/vcard-util';

/**
 * Trigger the browser download for a vCard export response (spec §8).
 * Large exports arrive as a signed Storage `downloadUrl`; small exports inline as
 * base64. On iOS Safari the download opens the share/import sheet directly, which
 * is the intended Apple Contacts hand-off.
 * The native app has no downloads: there both kinds go to the share sheet.
 * The export is audited server-side (`recordServerExport` in the vcard function), never here.
 * @returns false when the native share sheet was closed without sharing a small export
 */
export async function downloadVcfResponse(res: VcardExportResponse): Promise<boolean> {
  if (typeof window === 'undefined' || typeof document === 'undefined') return true;
  if (res.downloadUrl) {
    if (!Capacitor.isNativePlatform()) window.location.assign(res.downloadUrl);
    else if (!await downloadFromUrl(res.downloadUrl, res.filename)) throw new Error('the vCard file could not be loaded');
    return true;
  }
  if (!res.vcardBase64) return true;
  const bytes = Uint8Array.from(atob(res.vcardBase64), (c) => c.charCodeAt(0));
  const blob = new Blob([bytes], { type: 'text/vcard;charset=utf-8' });
  return saveBlob(blob, res.filename);
}
