/**
 * Jitsi config that turns off its «open in the app / continue in the browser» page on phones. A call started
 * from within our app always runs right here (embedded or in the in-app browser), never in the Jitsi app.
 * `deeplinking.disabled` is the current key, `disableDeepLinking` the older one still read by older servers.
 */
export const JITSI_NO_DEEP_LINKING = {
  disableDeepLinking: true,
  deeplinking: { disabled: true },
} as const;

/**
 * The address of a Jitsi room with its pass, for the new-tab / in-app-browser fallback (spec 1.184 §7).
 * The pass sits in the address bar; it works for this one room only and expires with the call.
 * The hash carries `JITSI_NO_DEEP_LINKING`, so a phone joins at once instead of asking about the Jitsi app.
 */
export function buildJitsiUrl(domain: string, roomName: string, jwt: string): string {
  return `https://${domain}/${encodeURIComponent(roomName)}?jwt=${encodeURIComponent(jwt)}`
    + '#config.disableDeepLinking=true&config.deeplinking.disabled=true';
}
