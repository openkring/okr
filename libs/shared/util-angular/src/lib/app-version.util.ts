/** Compares dotted version numbers: negative when a < b, 0 when equal, positive when a > b. Missing parts count as 0. */
export function compareAppVersions(a: string, b: string): number {
  const parts1 = a.split('.').map(Number);
  const parts2 = b.split('.').map(Number);

  for (let i = 0; i < Math.max(parts1.length, parts2.length); i++) {
    const part1 = parts1[i] || 0;
    const part2 = parts2[i] || 0;

    if (part1 < part2) return -1;
    if (part1 > part2) return 1;
  }

  return 0;
}

/** Native force-update policy of one app on one platform (spec 1.194 §3). */
export interface NativeVersionPolicy {
  /** Oldest native build that may still run, e.g. '7.62.3'. */
  minVersion?: string;
  /** Where the update dialog sends the member: Play listing, App Store page or TestFlight link. */
  storeUrl?: string;
}

export type NativePlatform = 'android' | 'ios';

/** `app-version/app-version` → `native`: keyed by appId (`buildId ?? appId`), then platform. */
export type NativeVersionMap = Record<string, Partial<Record<NativePlatform, NativeVersionPolicy>>>;

/** A floor must be exactly `major.minor.patch`; anything else is ignored rather than guessed at. */
const PLAIN_VERSION_RE = /^\d+\.\d+\.\d+$/;

/**
 * The native policy that blocks this build, or undefined when it may run (spec 1.194 §4).
 * Fails open: a missing doc, app, platform or floor, or a floor that is not a plain version
 * number, never locks members out.
 */
export function nativeUpdateRequired(
  config: { native?: NativeVersionMap } | undefined,
  appId: string,
  platform: NativePlatform,
  current: string,
): NativeVersionPolicy | undefined {
  const policy = config?.native?.[appId]?.[platform];
  const minVersion = policy?.minVersion;
  if (typeof minVersion !== 'string' || !PLAIN_VERSION_RE.test(minVersion)) return undefined;
  return compareAppVersions(current, minVersion) < 0 ? policy : undefined;
}

/**
 * Whether a web build is below the global floor `app-version.minVersion` and must update before it
 * is used at all. Fails open: no config, no floor, or a floor that is not a plain version number.
 */
export function webUpdateForced(config: { minVersion?: string } | undefined, currentVersion: string): boolean {
  const floor = config?.minVersion;
  return !!floor && PLAIN_VERSION_RE.test(floor) && compareAppVersions(currentVersion, floor) < 0;
}

/**
 * How a build below `minVersion` updates in front of the member (spec 1.10 §15.7): through the
 * service worker on the web, through Capawesome Live Updates in a native app that has the plugin.
 * Undefined: no way to update the web layer here (a store build without the plugin, a browser with
 * ngsw off) — then only the native floor (spec 1.194) or the update prompt applies.
 */
export type ForcedUpdateChannel = 'serviceWorker' | 'liveUpdate';

export function forcedUpdateChannel(
  native: boolean,
  serviceWorkerEnabled: boolean,
  liveUpdateAvailable: boolean,
): ForcedUpdateChannel | undefined {
  if (native) return liveUpdateAvailable ? 'liveUpdate' : undefined;
  return serviceWorkerEnabled ? 'serviceWorker' : undefined;
}
