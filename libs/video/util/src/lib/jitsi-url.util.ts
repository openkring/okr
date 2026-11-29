/**
 * The address of a Jitsi room with its pass, for the new-tab / in-app-browser fallback (spec 1.184 §7).
 * The pass sits in the address bar; it works for this one room only and expires with the call.
 */
export function buildJitsiUrl(domain: string, roomName: string, jwt: string): string {
  return `https://${domain}/${encodeURIComponent(roomName)}?jwt=${encodeURIComponent(jwt)}`;
}
