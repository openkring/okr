/** Visits and coarse device recognition of a travel journal's guests: the kind of device only, no version. */
export const VISIT_GAP_MS = 30 * 60 * 1000;

const GUEST_OS = ['iOS', 'iPadOS', 'Android', 'macOS', 'Windows', 'Linux', 'other'] as const;
const GUEST_BROWSERS = ['Safari', 'Chrome', 'Firefox', 'Edge', 'Samsung Internet', 'other'] as const;

export type GuestOs = (typeof GUEST_OS)[number];
export type GuestBrowser = (typeof GUEST_BROWSERS)[number];

export function guestDeviceOf(userAgent: string, maxTouchPoints: number): { os: GuestOs; browser: GuestBrowser } {
  return { os: osOf(userAgent, maxTouchPoints), browser: browserOf(userAgent) };
}

export function asGuestOs(value: unknown): GuestOs {
  return GUEST_OS.find((os) => os === value) ?? 'other';
}

export function asGuestBrowser(value: unknown): GuestBrowser {
  return GUEST_BROWSERS.find((browser) => browser === value) ?? 'other';
}

/** The shape `journalGuest` accepts as `deviceId`; a damaged stored value must be replaced, or no visit is recorded. */
export function isGuestBrowserId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
}

/** Activity up to 30 minutes after the last one still belongs to the same visit. */
export function isSameVisit(lastAt: string, now: string): boolean {
  return Date.parse(now) - Date.parse(lastAt) <= VISIT_GAP_MS;
}

// Order matters: iOS agents say «like Mac OS X», Android agents say «Linux».
function osOf(ua: string, maxTouchPoints: number): GuestOs {
  if (/iPad/.test(ua)) return 'iPadOS';
  if (/iPhone|iPod/.test(ua)) return 'iOS';
  if (/Android/.test(ua)) return 'Android';
  // iPadOS asks for desktop pages with a Mac user agent; only the touch screen tells them apart
  if (/Macintosh/.test(ua)) return maxTouchPoints > 1 ? 'iPadOS' : 'macOS';
  if (/Windows/.test(ua)) return 'Windows';
  if (/Linux/.test(ua)) return 'Linux';
  return 'other';
}

// Order matters: Edge and Samsung Internet also say «Chrome», and Chrome also says «Safari».
function browserOf(ua: string): GuestBrowser {
  if (/Edg(e|A|iOS)?\//.test(ua)) return 'Edge';
  if (/SamsungBrowser\//.test(ua)) return 'Samsung Internet';
  if (/Firefox\/|FxiOS\//.test(ua)) return 'Firefox';
  if (/Chrome\/|CriOS\//.test(ua)) return 'Chrome';
  if (/Version\/.*Safari\//.test(ua)) return 'Safari';
  return 'other';
}
