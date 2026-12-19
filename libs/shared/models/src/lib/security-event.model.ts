import { DEFAULT_KEY, DEFAULT_TENANTS } from '@okr/shared-constants';
import { OkrModel } from './base.model';

export type SecuritySeverity = 'info' | 'low' | 'medium' | 'high';
export type SecurityEventStatus = 'open' | 'acknowledged' | 'falsePositive' | 'actioned';

/** Spec 1.228 §3.1. */
export type SecurityEventType =
  | 'loginFailedBurst'
  | 'resetBurst'
  | 'enumeration'
  | 'rejectedBurst'
  | 'signInForeign'
  | 'impossibleTravel'
  | 'newDevicePrivileged'
  | 'signInWhileRowing'
  | 'parallelSessions'
  | 'unusualSession' // new network, new device or VPN/hosting address of an ordinary user
  | 'blockedSignIn'
  | 'export'
  | 'print'
  | 'exportBurst'
  | 'exportAfterSuspicious'
  | 'roleChanged'
  | 'groupAdminChanged'
  | 'credentialChanged'
  | 'stepUp'
  | 'stepUpFailed'
  | 'adminAction'
  | 'callDenied'
  | 'paymentFraud'
  | 'massMailing'
  | 'massDelete'
  | 'persistence'
  | 'vaultProbe'
  | 'ransomware' // W1-W6, W9; details.signal names the finding (spec 1.228 plan E)
  | 'infraChange' // C1-C3: rules release, function deploy, secret change outside a deploy window
  | 'detectionDown'; // the watchdog: the detection itself stopped or cannot push

/** Per-tenant security settings (`AppConfig.security`). Absent = defaults. */
export interface SecurityConfig {
  allowedCountries?: string[]; // ISO-2; default CH, DE, AT, IT, FR, LI
  alertSeverity?: SecuritySeverity; // push threshold; default 'medium'
  blockForeignSignIn?: boolean; // true: refuse sign-ins of admins and privileged users from other countries; default off
}

/**
 * A finding of the security event detection (spec 1.228). Written by functions only,
 * readable by the operator only. Anonymous events carry `tenants: ['system']`.
 */
export class SecurityEventModel implements OkrModel {
  public okey = DEFAULT_KEY;
  public tenants: string[] = DEFAULT_TENANTS;
  public isArchived = false;

  public createdAt = ''; // StoreDateTime
  public type: SecurityEventType = 'loginFailedBurst';
  public severity: SecuritySeverity = 'info';
  public score = 0; // summed rule scores
  public rules: string[] = []; // ids of the rules that fired
  public uid = ''; // empty for anonymous events
  public personKey = '';
  public loginName = ''; // attempted email / loginId (anonymous events: what was tried)
  public ip = ''; // removed after retention
  public country = ''; // ISO-2
  public asn = 0;
  public asnOrg = '';
  public userAgent = '';
  public count = 1; // aggregated attempts (rate events)
  public details: Record<string, string> = {}; // e.g. tripKey, otherSessionKey, previousCountry
  public status: SecurityEventStatus = 'open';
  public handledBy = '';
  public handledAt = '';
  public note = '';
  public activityKeys: string[] = []; // security-activity docs that triggered or belong to this event
  public legalHold = false; // freezes retention of the event and its activities
  public dedupeKey = ''; // subject|type|yyyyMMddHH, aggregates repeats into one event
  public lastPushAt = ''; // ISO 8601 UTC with ms; push de-duplication (1 per subject+type per 6 h)
  public historyCount = 0; // number of case-history entries; head of the hash chain (history ids 000001…)
  public historyHash = ''; // hash of the newest case-history entry ('' before the first)
  public followUpKey = ''; // on the first event of a dedupeKey once handled: the open event later raises of that hour aggregate into

  constructor(tenantId: string) {
    this.tenants = [tenantId];
  }
}

/** Case history `security-events/{id}/history/{entryId}`, append-only hash chain. */
export interface SecurityEventHistoryEntry {
  at: string; // ISO 8601 UTC with milliseconds
  by: string; // uid of the operator, 'system:<function>', or 'auto:<rule>' for an automatic lock
  kind:
    | 'created'
    | 'scoreRaised'
    | 'countIncreased'
    | 'activityLinked'
    | 'pushSent'
    | 'statusChanged'
    | 'note'
    | 'action'
    | 'legalHold'
    | 'reportExported';
  text: string; // human-readable, e.g. «Status open → acknowledged»
  details: Record<string, string>; // e.g. from/to, action name, recipients, report sha256
  prevHash: string; // sha256 of the previous entry
  hash: string; // sha256 over this entry incl. prevHash
}

export const SecurityEventCollection = 'security-events';
export const SecurityEventHistoryCollection = 'history';
export const KnownNetworksCollection = 'known-networks'; // server-only, per uid
export const SecurityCountersCollection = 'security-counters'; // server-only, hourly counters
export const SecurityEventModelName = 'securityEvent';

/**
 * The project write lock: the single doc `security/lock` (spec 1.228 §4.9). Written by functions only
 * (Admin SDK), readable by the operator only. The doc is the lock: while it exists, whatever it holds, the
 * rules refuse client writes; unlocking deletes it (so `readOnly` is always true in a stored doc).
 * Its case history stays and lives in `security/lock/history/{n}` (`SecurityEventHistoryEntry`, kind `action`,
 * `details.action` `lock` | `unlock`).
 */
export class SecurityLockModel {
  public readOnly = false;
  public since = ''; // ISO 8601 UTC
  public by = ''; // uid of the operator, or 'auto:<rule>' for an automatic lock
  public reason = '';
  public eventKey = ''; // the security event that caused the lock, if any
}

export const SecurityLockCollection = 'security';
export const SecurityLockDocId = 'lock';
