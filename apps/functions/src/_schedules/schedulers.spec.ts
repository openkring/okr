import { describe, expect, it } from 'vitest';
import {
  NIGHTLY_JOBS, MORNING_JOBS, EVENING_JOBS, HALF_HOURLY_JOBS,
  NIGHTLY_OPTIONS, MORNING_OPTIONS, EVENING_OPTIONS, HALF_HOURLY_OPTIONS,
  nightlyMaintenance, morningJobs, eveningJobs, halfHourlyJobs,
} from './schedulers';
import { matrixAdminToken } from '../matrix-simple/shared';
import { SRV_SECRETS } from '../_gateway/adapters/srv';
import { stripeSecretKey } from '../collection/stripe-port';
import { pingenClientId, pingenClientSecret, pingenOrganisationId } from '../pingen/pingen-client';
import { infomaniakApiToken } from '../infomaniak/infomaniak-client';
import { gcpBillingAccounts } from '../subscription-cost';
import { geminiApiKey } from '../rag/file-store';
import { maxmindAccountId, maxmindLicenseKey } from '../security/geo-refresh';
import { ALL_ESIGN_SECRETS } from '../esign/shared';
import { EXTDOC_SECRETS } from '../external-doc/secrets';
import { CALSYNC_SECRETS, calsyncSigningKey, calsyncTokenKey } from '../calendar/google-sync/secrets';

const names = (jobs: { name: string }[]) => jobs.map((j) => j.name);

describe('time-slot schedulers', () => {
  it('nightly runs its thirty-four jobs in order, the drawing version cleanup last; the ledger balance check and the cleanup only on Sundays', () => {
    expect(names(NIGHTLY_JOBS)).toEqual(['tripStatsReconcile', 'crewTrackCleanup', 'trackerExpiry', 'departureCleanup', 'roomPostPolicySweep', 'expiredMembershipSweep', 'groupMemberKeysReconcile', 'pinboardSweep', 'billScanReap', 'contractPreviewReap', 'privacyExportReap', 'logRetention', 'mailingLettersReap', 'mailPageDraftReap', 'newsletterSignupReap', 'courseEndTasks', 'marketplaceExpiry', 'uhuMaintenance', 'energyFiguresFetch', 'webhookStuckCheck', 'residenceSwitch', 'contactsDavRebuild', 'ledgerBalanceWeekly', 'mailAliasSweep', 'vaultWindows', 'gcpCostSync', 'securityRetention', 'geminiIndexQueue', 'contractSigningCheck', 'postVersandReconcile', 'externalCalendarSync', 'calendarSync', 'refreshGeoDatabases', 'drawingVersionsWeekly']);
    const ledger = NIGHTLY_JOBS.find((j) => j.name === 'ledgerBalanceWeekly');
    expect(ledger?.when?.(new Date('2026-11-29T02:15:00Z'))).toBe(true);  // Sunday 03:15 Zurich
    expect(ledger?.when?.(new Date('2026-11-30T02:15:00Z'))).toBe(false);
    const drawings = NIGHTLY_JOBS.find((j) => j.name === 'drawingVersionsWeekly');
    expect(drawings?.when?.(new Date('2026-11-29T02:15:00Z'))).toBe(true);  // Sunday 03:15 Zurich
    expect(drawings?.when?.(new Date('2026-11-30T02:15:00Z'))).toBe(false); // Monday
  });

  it('morning runs its eleven jobs in order; monthlyBilling only on the 1st in Zurich, billingDaily every day', () => {
    // uhuDigest last: an unbounded notification job must never starve billing in the shared slot
    expect(names(MORNING_JOBS)).toEqual(['contractDeadlineScan', 'snbRates', 'geminiRate', 'partnerHeartbeats', 'taskDaily', 'pruneStalePushTokens', 'caleventOrganiserReminders', 'regasoftApiWatch', 'monthlyBilling', 'billingDaily', 'uhuDigest']);
    expect(MORNING_JOBS[9].when).toBeUndefined();
    const billing = MORNING_JOBS[8];
    expect(billing.when?.(new Date('2026-12-01T06:00:00Z'))).toBe(true); // 07:00 Zurich
    expect(billing.when?.(new Date('2026-07-01T05:00:00Z'))).toBe(true); // 07:00 Zurich (summer time)
    expect(billing.when?.(new Date('2026-12-02T06:00:00Z'))).toBe(false);
    expect(MORNING_JOBS.filter((j) => !['uhuDigest', 'monthlyBilling'].includes(j.name)).every((j) => j.when === undefined)).toBe(true);
  });

  it('uhuDigest runs on Mondays only', () => {
    const digest = MORNING_JOBS.find((j) => j.name === 'uhuDigest');
    expect(digest?.when?.(new Date('2026-12-07T06:00:00Z'))).toBe(true);
    expect(digest?.when?.(new Date('2026-12-08T06:00:00Z'))).toBe(false);
  });

  it('evening runs its two jobs in order', () => {
    expect(names(EVENING_JOBS)).toEqual(['billApproverDaily', 'tripEndOfDayClose']);
  });

  it('half-hourly: the watchdog first, orphanSessions, diaryDailyEntries, congratsDelivery, congratsBirthdays, calendarSyncRetry and externalDocSync every run, the hourly jobs only in the :00 run', () => {
    expect(names(HALF_HOURLY_JOBS)).toEqual(['securityWatchdog', 'orphanSessions', 'fileTransferReap', 'weatherFetch', 'diaryDailyEntries', 'congratsDelivery', 'congratsBirthdays', 'calendarSyncRetry', 'externalDocSync']);
    const [watchdog, orphans, reap, weather, diary, congrats, birthdays, calsync, extdoc] = HALF_HOURLY_JOBS;
    expect(calsync.when).toBeUndefined();
    expect(watchdog.when).toBeUndefined();
    expect(orphans.when).toBeUndefined();
    expect(diary.when).toBeUndefined();
    expect(congrats.when).toBeUndefined();
    expect(birthdays.when).toBeUndefined();
    expect(extdoc.when).toBeUndefined();
    const at = (minute: number) => new Date(2026, 9, 24, 10, minute);
    for (const job of [reap, weather]) {
      expect(job.when?.(at(0))).toBe(true);
      expect(job.when?.(at(30))).toBe(false);
    }
  });

  it('scheduler options match the slot table', () => {
    const { secrets, ...nightly } = NIGHTLY_OPTIONS;
    expect(nightly).toEqual({ schedule: '15 3 * * *', timeZone: 'Europe/Zurich', region: 'europe-west6', timeoutSeconds: 540, memory: '512MiB' });
    expect(secrets).toEqual([matrixAdminToken, pingenClientId, pingenClientSecret, pingenOrganisationId, infomaniakApiToken, gcpBillingAccounts, maxmindAccountId, maxmindLicenseKey, geminiApiKey, ...CALSYNC_SECRETS, ...ALL_ESIGN_SECRETS]);
    expect(MORNING_OPTIONS).toEqual({ schedule: '0 7 * * *', timeZone: 'Europe/Zurich', region: 'europe-west6', timeoutSeconds: 540, memory: '256MiB', secrets: [matrixAdminToken, ...SRV_SECRETS, stripeSecretKey] });
    expect(EVENING_OPTIONS).toEqual({ schedule: '50 23 * * *', timeZone: 'Europe/Zurich', region: 'europe-west6', timeoutSeconds: 300 });
    expect(HALF_HOURLY_OPTIONS).toEqual({ schedule: '*/30 * * * *', timeZone: 'Europe/Zurich', region: 'europe-west6', timeoutSeconds: 540, memory: '512MiB', secrets: [...EXTDOC_SECRETS, calsyncTokenKey, calsyncSigningKey, 'SENTRY_FUNCTIONS_DSN'] });
  });

  it('exports four callable schedule functions', () => {
    for (const fn of [nightlyMaintenance, morningJobs, eveningJobs, halfHourlyJobs]) {
      expect(typeof fn).toBe('function');
      expect(fn.__endpoint?.scheduleTrigger?.schedule).toBeTruthy();
    }
    expect(nightlyMaintenance.__endpoint.scheduleTrigger?.schedule).toBe('15 3 * * *');
    expect(halfHourlyJobs.__endpoint.scheduleTrigger?.schedule).toBe('*/30 * * * *');
  });
});
