import { InjectionToken } from "@angular/core";

/** `fixed`: the tenant comes from the build. `runtime`: chosen on the device (spec 1.179, see boot-tenant.ts). */
export type TenantMode = 'fixed' | 'runtime';

export interface OkrEnvironment {
  production: boolean;
  useEmulators: boolean;
  tenantId: string;
  appId: string; // human-readable app identifier for per-app branding (e.g. 'scs', 'test')
  /**
   * The build's own app id when it differs from `appId`: the iOS portal serves tenant `scs` from the
   * `kring` build, so `appId` (mail templates, branding) is `scs` and `buildId` (its version in
   * `app-version.deployed`) is `kring`. Absent in tenant apps — use `buildId ?? appId`.
   */
  buildId?: string;
  /** `'runtime'` when this start's tenant was chosen on the device (the iOS portal); absent in tenant apps. */
  tenantMode?: TenantMode;
  firebase: {       
    apiKey: string;
    authDomain: string;
    projectId: string;
    storageBucket: string;
    messagingSenderId: string;
    appId: string;
    measurementId: string;
  },
  services: {
    matrixHomeserver: string;
    appcheckRecaptchaEnterpriseKey: string;
    /** Google Maps key of the browser, restricted to our websites. Read it through `googleMapsKey` (iOS has its own). */
    gmapKey: string;
    /** Google Maps key of the iOS apps, restricted to their bundle ids. Absent: iOS uses `gmapKey`. */
    gmapIosKey?: string;
    imgixBaseUrl: string;
    fcmVapidKey?: string; // Web Push VAPID key (Firebase Console → Project Settings → Cloud Messaging)
    /**
     * Fixed App Check debug token for local development, from FIREBASE_APPCHECK_DEBUG_TOKEN
     * in the app's git-ignored .env. Without it the SDK mints a RANDOM token per browser
     * profile and stores it in IndexedDB — clearing site data or switching profile silently
     * invalidates it, and every Firestore listener starts failing with "Missing or
     * insufficient permissions". Register the fixed token once under App Check → Manage
     * debug tokens and it survives all of that.
     *
     * `set-env.js` writes this ONLY for development builds. A production bundle carrying a
     * debug token would be an App Check bypass shipped to every user.
     */
    appcheckDebugToken?: string;
  },
  sentry?: {
    dsn: string;                                        // EU (DE) project DSN, e.g. https://...ingest.de.sentry.io/...
    environment: 'development' | 'staging' | 'production';
    release: string;                                    // '<tenantId>@<package.json version>'
    tracesSampleRate: number;                           // 0 in dev, 0.1 in prod
    enabled: boolean;                                   // false in dev / when no DSN
  }
}

export const ENV = new InjectionToken<OkrEnvironment>('environment');
