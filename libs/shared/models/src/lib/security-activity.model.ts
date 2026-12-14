import { DEFAULT_KEY, DEFAULT_TENANTS } from '@okr/shared-constants';
import { OkrModel } from './base.model';

/**
 * The raw, append-only activity log of the security event detection (spec 1.228 §3.4):
 * the evidence behind the findings in `security-events`. No client access.
 */
export class SecurityActivityModel implements OkrModel {
  public okey = DEFAULT_KEY;
  public tenants: string[] = DEFAULT_TENANTS;
  public isArchived = false;

  public at = ''; // ISO 8601 UTC, milliseconds
  public type = ''; // signIn | sessionStart | sessionHeartbeat | export | print | roleChange | groupAdminChange | credentialChange | adminAction | callDenied | stepUp | …
  public uid = '';
  public personKey = '';
  public loginName = ''; // email / loginId as it was at that moment
  public authMethod = ''; // password | passkey | customToken | emailLink
  public impersonatedBy = '';
  public sessionKey = '';
  public authTime = ''; // auth_time of the ID token
  public ip = '';
  public country = '';
  public asn = 0;
  public asnOrg = '';
  public userAgent = '';
  public appVersion = '';
  public functionName = ''; // callable / trigger that recorded it
  public traceId = ''; // Cloud Logging trace id
  public target = ''; // affected uid / personKey / group / document path
  public before: Record<string, string> = {};
  public after: Record<string, string> = {};
  public details: Record<string, string> = {};
  public hold = false; // legal hold

  constructor(tenantId: string) {
    this.tenants = [tenantId];
  }
}

export const SecurityActivityCollection = 'security-activity';
export const SecurityActivityModelName = 'securityActivity';
