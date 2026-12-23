import type { FirebaseApp } from 'firebase/app';
import { type AppCheck, getToken, initializeAppCheck } from 'firebase/app-check';
import { chooseAppCheckProvider } from './app-check-provider';
import type { OkrEnvironment } from './env';

const instances = new WeakMap<FirebaseApp, AppCheck>();

/**
 * App Check for a SECOND Firebase app of this start (the portal opening the saved login of another
 * tenant, spec 1.179). The app of the start is set up in main.ts.
 *
 * Call it before `initializeAuth` and open no login when it rejects: Auth confirms a stored login
 * with the server as soon as it opens it, App Check is enforced there, and a refusal for any reason
 * but a lost network makes Auth DELETE that login.
 */
export async function ensureAppCheckFor(app: FirebaseApp, env: OkrEnvironment): Promise<void> {
  let instance = instances.get(app);
  if (!instance) {
    const { provider } = chooseAppCheckProvider({
      production: env.production,
      recaptchaEnterpriseKey: env.services.appcheckRecaptchaEnterpriseKey,
      debugToken: env.services.appcheckDebugToken,
    });
    instance = initializeAppCheck(app, { provider, isTokenAutoRefreshEnabled: true });
    instances.set(app, instance);
  }
  await getToken(instance);
}
