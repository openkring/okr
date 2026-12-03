import { DEFAULT_KEY, DEFAULT_TENANTS } from '@okr/shared-constants';
import { OkrModel } from './base.model';

// Defined here to avoid a dependency on @okr/shared-util-angular (which would create a circular risk).
// Keep in sync with BrowserName in platform.util.ts.
export type BrowserName = 'safari' | 'chrome' | 'firefox' | 'opera' | 'other';
export type OsName = 'ios' | 'android' | 'macos' | 'windows' | 'other';

export class SessionModel implements OkrModel {
  public okey = DEFAULT_KEY;
  public tenants: string[] = DEFAULT_TENANTS;
  public isArchived = false;

  public startedAt = '';        // StoreDateTime: yyyyMMddHHmmss
  public endedAt = '';          // StoreDateTime, empty while active
  public lastSeenAt = '';       // StoreDateTime, updated by heartbeat every 5 min
  public durationSeconds = 0;   // set on session end
  public isActive = true;

  public userKey = '';          // UserModel.okey, empty for anonymous sessions
  public userEmail = '';        // Firebase Auth email, empty for anonymous sessions

  public browser: BrowserName = 'other';
  public os: OsName = 'other';
  public appVersion = '';       // monorepo version of the client bundle (CURRENT_APP_VERSION); '' on sessions before 2026-12

  public index = '';            // search index: lowercased "userEmail browser os"

  constructor(tenantId: string) {
    this.tenants = [tenantId];
  }
}

export const SessionCollection = 'sessions';
export const SessionModelName = 'session';
