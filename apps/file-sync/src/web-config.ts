import type { FirebaseWebConfig } from './config';

/**
 * The «file-sync» Firebase Web App (project bkaiser-org). These values are public — every web app ships
 * them — so they are built in and `login` needs no `--firebase`. Flags and a stored tenant config still
 * override them (the emulators). The appId must match FILE_SYNC_APP_ID in apps/functions/src/file-sync.
 */
export const DEFAULT_WEB_CONFIG: FirebaseWebConfig = {
  apiKey: 'AIzaSyCYkvOcurmarL4oHNnqnGTL8DYcBa4JZHU',
  authDomain: 'bkaiser-org.firebaseapp.com',
  projectId: 'bkaiser-org',
  storageBucket: 'bkaiser-org.appspot.com',
  appId: '1:502368729998:web:0db18cedfc705b218802df',
};
