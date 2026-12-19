import { describe, expect, it } from 'vitest';
import {
  ACTIVITY_RULE_IDS, ACTIVITY_RULE_SCORES, AdminSignals, CredentialSignals, ExportSignals, PRIVILEGED_ROLE_NAMES, RoleSignals,
  TAKEOVER_EVENT_TYPES, evaluateAdminRules, evaluateCredentialRules, evaluateExportRules, evaluateRoleRules,
  evaluateStepUpRules,
} from './activity-rules';

function exp(over: Partial<ExportSignals> = {}): ExportSignals {
  return {
    kind: 'export', pii: true, rows: 10, piiExportsLastHour: 1, piiRowsLastHour: 10, piiExportIn90d: true,
    takeoverWithin24h: false, countryAllowed: true, impersonated: false, carddavNewNetwork: false, ...over,
  };
}
function role(over: Partial<RoleSignals> = {}): RoleSignals {
  return {
    isGroup: false, added: [], removed: [], writer: 'w', target: 't', writerIsUser: true, writerPrivileged: false,
    writerTakeoverWithin24h: false, zurichHour: 12, ...over,
  };
}
function cred(over: Partial<CredentialSignals> = {}): CredentialSignals {
  return { kind: 'password', takeoverWithin24h: false, countryAllowed: true, impersonated: false, ...over };
}
function adm(over: Partial<AdminSignals> = {}): AdminSignals {
  return {
    action: 'syncAccount', emailChanged: false, initialPassword: false, adminTakeoverWithin24h: false,
    lastHour: { impersonate: 1, setPassword: 1, listUsers: 1 }, targetPrivileged: false, ...over,
  };
}

describe('constants', () => {
  it('scores', () => {
    expect(ACTIVITY_RULE_SCORES).toEqual({
      exportBurst: 50, exportAfterSuspicious: 80, exportForeign: 60, firstExport: 10, carddavNew: 40, impersonatedSensitive: 80,
      roleGrantPriv: 40, roleSelf: 90, roleAfterSuspicious: 80, roleOffHours: 15,
      credAfterSuspicious: 80, credForeign: 60,
      impersonation: 60, adminSetCredential: 60, adminAfterSuspicious: 90, adminBurst: 60, targetPrivileged: 30,
      securityConfig: 90, deleteLogin: 30,
      stepUpFailBurst: 60,
    });
  });
  it('lists each rule id once', () => {
    expect(new Set(ACTIVITY_RULE_IDS).size).toBe(ACTIVITY_RULE_IDS.length);
    expect([...ACTIVITY_RULE_IDS].sort()).toEqual(Object.keys(ACTIVITY_RULE_SCORES).sort());
  });
  it('privileged roles and takeover types', () => {
    expect(PRIVILEGED_ROLE_NAMES).toEqual(['admin', 'privileged', 'treasurer', 'auditor', 'paymentApprover']);
    expect(TAKEOVER_EVENT_TYPES).toEqual([
      'signInForeign', 'impossibleTravel', 'newDevicePrivileged', 'signInWhileRowing', 'parallelSessions', 'unusualSession',
    ]);
  });
});

describe('evaluateExportRules', () => {
  it('quiet export fires nothing', () => {
    expect(evaluateExportRules(exp())).toEqual({ rules: [], score: 0, severity: 'info' });
  });
  it('E1: 5 pii exports in the hour fire exportBurst, 4 do not; 500 rows fire it too', () => {
    expect(evaluateExportRules(exp({ piiExportsLastHour: 5 })).rules).toEqual(['exportBurst']);
    expect(evaluateExportRules(exp({ piiExportsLastHour: 4 })).rules).toEqual([]);
    expect(evaluateExportRules(exp({ piiRowsLastHour: 500 })).rules).toEqual(['exportBurst']);
    expect(evaluateExportRules(exp({ piiRowsLastHour: 499 })).rules).toEqual([]);
  });
  it('E2: pii export or print after a takeover fires, non-pii does not', () => {
    expect(evaluateExportRules(exp({ takeoverWithin24h: true })).rules).toEqual(['exportAfterSuspicious']);
    expect(evaluateExportRules(exp({ kind: 'print', takeoverWithin24h: true })).rules).toEqual(['exportAfterSuspicious']);
    expect(evaluateExportRules(exp({ pii: false, takeoverWithin24h: true })).rules).toEqual([]);
  });
  it('E3: foreign country fires, null does not', () => {
    expect(evaluateExportRules(exp({ countryAllowed: false })).rules).toEqual(['exportForeign']);
    expect(evaluateExportRules(exp({ countryAllowed: null })).rules).toEqual([]);
  });
  it('E4: first pii export is info', () => {
    const r = evaluateExportRules(exp({ piiExportIn90d: false }));
    expect(r).toEqual({ rules: ['firstExport'], score: 10, severity: 'info' });
    expect(evaluateExportRules(exp({ piiExportIn90d: false, kind: 'print' })).rules).toEqual([]);
  });
  it('E5: carddav from a new network', () => {
    expect(evaluateExportRules(exp({ kind: 'carddav', carddavNewNetwork: true })).rules).toEqual(['carddavNew']);
    expect(evaluateExportRules(exp({ kind: 'carddav' })).rules).toEqual([]);
  });
  it('T6: impersonated pii export', () => {
    expect(evaluateExportRules(exp({ impersonated: true }))).toEqual({ rules: ['impersonatedSensitive'], score: 80, severity: 'medium' });
    expect(evaluateExportRules(exp({ impersonated: true, pii: false })).rules).toEqual([]);
  });
  it('sums the scores', () => {
    const r = evaluateExportRules(exp({ takeoverWithin24h: true, countryAllowed: false }));
    expect(r.score).toBe(140);
    expect(r.severity).toBe('high');
  });
});

describe('evaluateRoleRules', () => {
  it('P1: privileged writer 60 medium, other 40 low', () => {
    expect(evaluateRoleRules(role({ added: ['privileged'] }))).toEqual({ rules: ['roleGrantPriv'], score: 40, severity: 'low' });
    expect(evaluateRoleRules(role({ added: ['privileged'], writerPrivileged: true }))).toEqual({
      rules: ['roleGrantPriv'], score: 60, severity: 'medium',
    });
    expect(evaluateRoleRules(role({ added: ['member'] })).rules).toEqual([]);
  });
  it('P2: self change is high, never for a group', () => {
    expect(evaluateRoleRules(role({ writer: 'x', target: 'x', added: ['member'] }))).toEqual({
      rules: ['roleSelf'], score: 90, severity: 'high',
    });
    expect(evaluateRoleRules(role({ writer: 'x', target: 'x', isGroup: true })).rules).toEqual([]);
  });
  it('P3: writer after a takeover', () => {
    expect(evaluateRoleRules(role({ writerTakeoverWithin24h: true })).rules).toEqual(['roleAfterSuspicious']);
  });
  it('P4: off hours when roles are added', () => {
    for (const h of [23, 0, 5]) expect(evaluateRoleRules(role({ added: ['member'], zurichHour: h })).rules).toEqual(['roleOffHours']);
    expect(evaluateRoleRules(role({ added: ['member'], zurichHour: 6 })).rules).toEqual([]);
    expect(evaluateRoleRules(role({ removed: ['member'], zurichHour: 2 })).rules).toEqual([]);
  });
  it('writer is not a user: nothing', () => {
    expect(evaluateRoleRules(role({ writerIsUser: false, added: ['admin'], writer: 'x', target: 'x' }))).toEqual({
      rules: [], score: 0, severity: 'info',
    });
  });
});

describe('evaluateCredentialRules', () => {
  it('S1', () => {
    for (const kind of ['passkeyAdded', 'email', 'password'] as const)
      expect(evaluateCredentialRules(cred({ kind, takeoverWithin24h: true })).rules).toEqual(['credAfterSuspicious']);
    expect(evaluateCredentialRules(cred({ kind: 'passkeyRemoved', takeoverWithin24h: true })).rules).toEqual([]);
  });
  it('S2', () => {
    expect(evaluateCredentialRules(cred({ countryAllowed: false }))).toEqual({ rules: ['credForeign'], score: 60, severity: 'medium' });
    expect(evaluateCredentialRules(cred({ countryAllowed: null })).rules).toEqual([]);
  });
  it('T6', () => {
    expect(evaluateCredentialRules(cred({ impersonated: true })).rules).toEqual(['impersonatedSensitive']);
  });
});

describe('evaluateAdminRules', () => {
  it('T1', () => {
    expect(evaluateAdminRules(adm({ action: 'impersonate' }))).toEqual({ rules: ['impersonation'], score: 60, severity: 'medium' });
  });
  it('T2', () => {
    for (const action of ['setPassword', 'swapLoginEmail', 'setLoginId'] as const)
      expect(evaluateAdminRules(adm({ action })).rules).toEqual(['adminSetCredential']);
    expect(evaluateAdminRules(adm({ action: 'updateLogin', emailChanged: true })).rules).toEqual(['adminSetCredential']);
    expect(evaluateAdminRules(adm({ action: 'updateLogin' })).rules).toEqual([]);
    expect(evaluateAdminRules(adm({ action: 'createLogin', initialPassword: true })).rules).toEqual(['adminSetCredential']);
    expect(evaluateAdminRules(adm({ action: 'createLogin' })).rules).toEqual([]);
  });
  it('T3', () => {
    expect(evaluateAdminRules(adm({ adminTakeoverWithin24h: true }))).toEqual({
      rules: ['adminAfterSuspicious'], score: 90, severity: 'high',
    });
  });
  it('T4', () => {
    expect(evaluateAdminRules(adm({ lastHour: { impersonate: 3, setPassword: 0, listUsers: 0 } })).rules).toEqual(['adminBurst']);
    expect(evaluateAdminRules(adm({ lastHour: { impersonate: 0, setPassword: 3, listUsers: 0 } })).rules).toEqual(['adminBurst']);
    expect(evaluateAdminRules(adm({ lastHour: { impersonate: 0, setPassword: 0, listUsers: 20 } })).rules).toEqual(['adminBurst']);
    expect(evaluateAdminRules(adm({ lastHour: { impersonate: 2, setPassword: 2, listUsers: 19 } })).rules).toEqual([]);
  });
  it('T5', () => {
    expect(evaluateAdminRules(adm({ action: 'deleteLogin', targetPrivileged: true })).rules).toEqual(['targetPrivileged', 'deleteLogin']);
    expect(evaluateAdminRules(adm({ action: 'setPassword', targetPrivileged: true })).rules).toContain('targetPrivileged');
    expect(evaluateAdminRules(adm({ action: 'impersonate', targetPrivileged: true })).rules).toContain('targetPrivileged');
    expect(evaluateAdminRules(adm({ action: 'syncAccount', targetPrivileged: true })).rules).toEqual([]);
  });
  it('T7', () => {
    expect(evaluateAdminRules(adm({ action: 'securityConfig' }))).toEqual({ rules: ['securityConfig'], score: 90, severity: 'high' });
  });
  it('deleteLogin scores 30', () => {
    expect(evaluateAdminRules(adm({ action: 'deleteLogin' }))).toEqual({ rules: ['deleteLogin'], score: 30, severity: 'low' });
  });
  it('listUsers alone scores 0', () => {
    expect(evaluateAdminRules(adm({ action: 'listUsers' })).score).toBe(0);
  });
});

describe('evaluateStepUpRules', () => {
  it('S3: three failures in 15 minutes fire, two do not', () => {
    expect(evaluateStepUpRules(2)).toEqual({ rules: [], score: 0, severity: 'info' });
    expect(evaluateStepUpRules(3)).toEqual({ rules: ['stepUpFailBurst'], score: 60, severity: 'medium' });
    expect(evaluateStepUpRules(5).rules).toEqual(['stepUpFailBurst']);
  });
});
