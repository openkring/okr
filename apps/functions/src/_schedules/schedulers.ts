// Four time-slot schedulers replace fifteen onSchedule functions (spec 1.118 A9). Each slot runs
// the unchanged job bodies in sequence via runJobs: one job's failure is logged, the rest still run.
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { zurichStoreDate } from '@okr/shared-util-core';
import { runJobs, type NamedJob } from '../_fanout';
import { matrixAdminToken } from '../matrix-simple/shared';
import { runTripStatsReconcile, runTripEndOfDayClose } from '../trip';
import { runCrewTrackCleanup } from '../trip/crew-track';
import { runDepartureCleanup } from '../trip/departure';
import { runTrackerExpiry } from '../trip/tracker-expiry';
import { runRoomPostPolicySweep } from '../matrix-simple/post-policy-sync';
import { runExpiredMembershipSweep } from '../auth/account-sync';
import { runGroupMemberKeysReconcile } from '../group/group-member-keys.handler';
import { runPinboardSweep } from '../matrix-simple/pinboard';
import { runBillScanReap } from '../ocr/reap-bill-scans';
import { runPrivacyExportReap } from '../privacy/reap-exports';
import { runContractDeadlineScan } from '../contract';
import { runContractSigningCheck } from '../contract/contract-signing';
import { ALL_ESIGN_SECRETS } from '../esign/shared';
import { runContractPreviewReap } from '../contract/reap-contract-previews';
import { runSnbRates } from '../exchange-rate/fetch-snb-rates';
import { runGeminiRate } from '../_gemini/rate';
import { runGeminiIndexQueue } from '../_gemini/index-queue';
import { geminiApiKey } from '../rag/file-store';
import { runPartnerHeartbeats } from '../business';
import { runTaskDaily } from '../task/task-daily';
import { isMondayInZurich, runUhuDigest } from '../uhu/digest';
import { runPruneStalePushTokens } from '../push-tokens/prune-stale-tokens';
import { runBillApproverDaily } from '../bill/bill-approver-daily';
import { runOrphanSessionCleanup } from '../session';
import { runLogRetention } from '../privacy/log-retention';
import { runFileTransferReap } from '../file-transfer/reap-file-transfers';
import { runWeatherFetch } from '../weather/fetch-weather';
import { runEnergyFiguresFetch } from '../energy/fetch-energy-figures';
import { runRegasoftApiWatch } from '../srv/api-watch';
import { SRV_SECRETS } from '../_gateway/adapters/srv';
import { runCourseEndTasks } from '../course/course-end-tasks';
import { runMarketplaceExpiry } from '../marketplace/expiry';
import { runUhuMaintenance } from '../uhu/maintenance';
import { runWebhookStuckCheck } from '../_webhooks/stuck-check';
import { runMailingLettersReap } from '../email/mailing-letters';
import { runMailPageDraftReap } from '../email/mail-page/mail-page';
import { runNewsletterSignupReap } from '../newsletter/reap-signups';
import { isFirstOfMonthInZurich, runMonthlyBillingRequests } from '../billing/billing-run';
import { runBillingDailyJob } from '../billing/billing-daily';
import { stripeSecretKey } from '../collection/stripe-port';
import { runPostReconcile } from '../pingen/reconcile';
import { runContactsDavRebuild } from '../contacts-dav/book';
import { runResidenceSwitch } from '../address/residence-switch';
import { isSundayInZurich, runLedgerBalanceWeekly } from '../ledger/ledger-books';
import { runDrawingVersionsWeekly } from '../drawing/drawing-versions.job';
import { runMailAliasSweep } from '../infomaniak/alias-sweep';
import { infomaniakApiToken } from '../infomaniak/infomaniak-client';
import { pingenClientId, pingenClientSecret, pingenOrganisationId } from '../pingen/pingen-client';
import { runVaultNightly } from '../vault/vault-nightly';
import { runGcpCostSync, gcpBillingAccounts } from '../subscription-cost';
import { realSyncDeps, runExternalDocSync } from '../external-doc/external-doc-sync';
import { EXTDOC_SECRETS } from '../external-doc/secrets';
import { runCaleventOrganiserReminders } from '../calendar/organiser';
import { runExternalCalendarSync } from '../calendar/external-feed.sync';
import { runCalendarSyncNightly, runCalendarSyncRetry } from '../calendar/google-sync/jobs';
import { CALSYNC_SECRETS } from '../calendar/google-sync/secrets';
import { refreshGeoDatabases, maxmindAccountId, maxmindLicenseKey } from '../security/geo-refresh';
import { runSecurityRetention } from '../security/retention';
import { runSecurityWatchdog } from '../security/watchdog';
import { runCongratsBirthdays } from '../congrats/birthdays';
import { runCongratsDelivery } from '../congrats/delivery';
import { runDiaryDailyEntries } from '../diary/diary-daily-entry';

const REGION = 'europe-west6';
const TIME_ZONE = 'Europe/Zurich';

export const NIGHTLY_JOBS: NamedJob[] = [
  { name: 'tripStatsReconcile', run: runTripStatsReconcile },
  { name: 'crewTrackCleanup', run: runCrewTrackCleanup },
  { name: 'trackerExpiry', run: runTrackerExpiry }, // after crewTrackCleanup: it unlinks first
  { name: 'departureCleanup', run: runDepartureCleanup }, // spec 1.158: stale activeTripKey safety net
  { name: 'roomPostPolicySweep', run: runRoomPostPolicySweep },
  { name: 'expiredMembershipSweep', run: runExpiredMembershipSweep },
  // spec 1.195: memberships that ended yesterday leave groups.memberKeys without any write
  { name: 'groupMemberKeysReconcile', run: runGroupMemberKeysReconcile },
  { name: 'pinboardSweep', run: runPinboardSweep },
  { name: 'billScanReap', run: runBillScanReap },
  { name: 'contractPreviewReap', run: runContractPreviewReap }, // spec 1.246: previews of generated contracts, after a day
  { name: 'privacyExportReap', run: runPrivacyExportReap },
  { name: 'logRetention', run: runLogRetention }, // sessions 3, activities 6 months (subject-data map)
  { name: 'mailingLettersReap', run: runMailingLettersReap },
  { name: 'mailPageDraftReap', run: runMailPageDraftReap }, // spec 1.172: unsent Versand page drafts after 30 days without an edit (spec 1.176)
  { name: 'newsletterSignupReap', run: runNewsletterSignupReap }, // spec 1.169: expired and confirmed sign-up docs
  { name: 'courseEndTasks', run: runCourseEndTasks },
  { name: 'marketplaceExpiry', run: runMarketplaceExpiry }, // spec 1.183 §13: reminder 7 days before the end, auto-close at it
  { name: 'uhuMaintenance', run: runUhuMaintenance }, // spec 1.188: expire/close requests, reminder on day 5, publish the rating queue in batches
  { name: 'energyFiguresFetch', run: runEnergyFiguresFetch },
  { name: 'webhookStuckCheck', run: runWebhookStuckCheck },
  // spec 1.164: the new address becomes the favorite on its moving date — before the CardDAV rebuild
  { name: 'residenceSwitch', run: runResidenceSwitch },
  // spec 1.159: rebuilds a CardDAV book only when due (weekly by default) — one read per tenant otherwise
  { name: 'contactsDavRebuild', run: runContactsDavRebuild },
  // spec 1.177: Sundays, a full rebuild of every set of books with ledger balances (about 34,000 reads for scs)
  { name: 'ledgerBalanceWeekly', run: (now) => runLedgerBalanceWeekly(now), when: isSundayInZurich },
  // spec 1.186: delegate windows start overnight, after residenceSwitch updated the favourites; sequential, 120 s budget
  { name: 'mailAliasSweep', run: (now) => runMailAliasSweep(now) },
  // spec 1.196 §9.1: vault handover windows end, delegate/office access follows the validity dates, recovery requests expire
  { name: 'vaultWindows', run: (now) => runVaultNightly(zurichStoreDate(now), now) },
  // spec 1.198 §6.1: monthly Google Cloud cost from the BigQuery billing export into cost-entries
  { name: 'gcpCostSync', run: async () => { await runGcpCostSync(gcpBillingAccounts.value()); } },
  // spec 1.228 §7: ip/userAgent cleared after 90 days, activities and events deleted after 1 year, known-networks > 90 days dropped; holds exempt
  { name: 'securityRetention', run: (now) => runSecurityRetention(now.toISOString()) },
  // spec 1.231 §4.4: documents waiting for the assistant's index, at most 50 a night, none while Gemini is blocked
  { name: 'geminiIndexQueue', run: runGeminiIndexQueue },
  // spec 1.246: contracts out for signature, at most 50. Starts none after 45 s; one that DeepSign hardly answers can take 90 s more
  { name: 'contractSigningCheck', run: runContractSigningCheck },
  // last but the Sunday drawing cleanup (which may be cut off harmlessly): the one job that calls an external API per item; it stops itself after RECONCILE_BUDGET_MS (120 s). The
  // geminiIndexQueue keeps to 120 s as well (one entry is cut after 60 s) and contractSigningCheck to 45 s (135 s at worst), so the
  // jobs above, these budgets and the slot's 540 s leave room for it; it is cut off mid-letter only if the jobs above take over
  // 195 s together (540 - 180 for the queue - 45 - 120), or 105 s in a night when DeepSign hardly answers.
  // Behind it, externalCalendarSync (120 s) and calendarSync (60 s disconnects + 90 s sync runs, plus the member running
  // at the deadline) have budgets too: with all of them used up (queue 180, signatures 45, reconcile 120, ICS 120, calendar 150 = 615 s)
  // the slot is too short and the jobs at the end are cut; each of them catches up the next night
  { name: 'postVersandReconcile', run: runPostReconcile },
  // spec 1.240 E1/E8: subscribed ICS calendars, one after the other with a 1 s pause; after the reconcile so it
  // can never cut it off. Starts no new calendar after NIGHTLY_SYNC_BUDGET_MS (120 s); order per tenant: healthy and failing interleaved, at most 5, tenants round-robin.
  { name: 'externalCalendarSync', run: (now) => runExternalCalendarSync(now) },
  // spec 1.244: ends connections that may no longer exist, brings every other Google calendar up to date (repairs
  // what the triggers missed); longest without a full run first, no new member after 90 s (60 s for ending connections)
  { name: 'calendarSync', run: (now) => runCalendarSyncNightly(now) },
  // spec 1.228: GeoLite2 databases for the security event rules; downloads only when a file is older than 30 days.
  // Late on purpose: it needs the most memory, and running out of it would end every job behind it
  { name: 'refreshGeoDatabases', run: refreshGeoDatabases },
  // spec 1.239 §10, after everything else (Sundays only): housekeeping must never delay the reconcile or the security
  // jobs above. Thins the version chains of at most 500 drawings saved in the last 60 days within a 60 s budget
  // (DRAWING_CLEANUP_BUDGET_MS); the relink is written before any delete, so a slot timeout mid-drawing leaves at most
  // orphan documents or files, never a broken chain. The rest waits a week.
  { name: 'drawingVersionsWeekly', run: (now) => runDrawingVersionsWeekly(now), when: isSundayInZurich },
];

export const MORNING_JOBS: NamedJob[] = [
  { name: 'contractDeadlineScan', run: runContractDeadlineScan },
  { name: 'snbRates', run: runSnbRates },
  // spec 1.231 §4.3: the USD to CHF month-end rate of the line above, copied to gemini-control/state (after snbRates)
  { name: 'geminiRate', run: runGeminiRate },
  { name: 'partnerHeartbeats', run: runPartnerHeartbeats },
  { name: 'taskDaily', run: runTaskDaily },
  { name: 'pruneStalePushTokens', run: runPruneStalePushTokens },
  // spec 1.226: the organiser reminder on organiserReminderDate (Zurich), once per event
  { name: 'caleventOrganiserReminders', run: (now) => runCaleventOrganiserReminders(now) },
  { name: 'regasoftApiWatch', run: () => runRegasoftApiWatch() },
  // the 1st (Zurich) only: one billing-run request per billable tenant; onBillingRunRequested does the work
  { name: 'monthlyBilling', run: (now) => runMonthlyBillingRequests(now), when: isFirstOfMonthInZurich },
  // every day: charge retries (day 3/7/14), due dates, pastDue → closing → closed, the billing mails
  { name: 'billingDaily', run: (now) => runBillingDailyJob(now) },
  // last, so it can never starve billing in the shared slot: Mondays (Zurich) only, one push per follower of UHU topics
  // with the library entries of the last 7 days (spec 1.188 B5)
  { name: 'uhuDigest', run: (now) => runUhuDigest(now), when: isMondayInZurich },
];

export const EVENING_JOBS: NamedJob[] = [
  { name: 'billApproverDaily', run: runBillApproverDaily },
  { name: 'tripEndOfDayClose', run: runTripEndOfDayClose },
];

/** The two former hourly jobs run only in the :00 run of the half-hourly scheduler. */
const onTheHour = (now: Date): boolean => now.getMinutes() < 30;

export const HALF_HOURLY_JOBS: NamedJob[] = [
  // first, every slot: a job that hangs before it must not silence the watchdog (spec 1.228 H1)
  { name: 'securityWatchdog', run: (now) => runSecurityWatchdog(now) },
  { name: 'orphanSessions', run: runOrphanSessionCleanup },
  { name: 'fileTransferReap', run: runFileTransferReap, when: onTheHour },
  { name: 'weatherFetch', run: runWeatherFetch, when: onTheHour },
  // spec 1.245: every slot, because each diary has its own time and time zone; before externalDocSync, the long one
  { name: 'diaryDailyEntries', run: (now) => runDiaryDailyEntries(now) },
  // spec 1.251: the cards of the day, in the 00:00 run; before externalDocSync, the long one
  { name: 'congratsDelivery', run: (now) => runCongratsDelivery(now) },
  // spec 1.251 §9: after the delivery, so that a card somebody made for the day is there first
  { name: 'congratsBirthdays', run: (now) => runCongratsBirthdays(now) },
  // spec 1.244: the Google calendar syncs in 'error' or with a skipped change, 60 s budget; before the long externalDocSync
  { name: 'calendarSyncRetry', run: (now) => runCalendarSyncRetry(now) },
  // every slot: renew Drive watch channels, import a linked file once its change has been quiet for 10 minutes
  { name: 'externalDocSync', run: (now) => runExternalDocSync(now.getTime(), realSyncDeps) },
];

// 03:15, not 02:00: 02:00-02:59 is skipped/repeated at DST changes; 03:15 was already the old slot of three of these jobs.
// 512MiB: each job fit 256MiB alone, but six in one instance hit 267MiB on 2026-10-25 (privacyExportReap was lost).
export const NIGHTLY_OPTIONS = { schedule: '15 3 * * *', timeZone: TIME_ZONE, region: REGION, timeoutSeconds: 540, memory: '512MiB' as const, secrets: [matrixAdminToken, pingenClientId, pingenClientSecret, pingenOrganisationId, infomaniakApiToken, gcpBillingAccounts, maxmindAccountId, maxmindLicenseKey, geminiApiKey, ...CALSYNC_SECRETS, ...ALL_ESIGN_SECRETS] };
export const MORNING_OPTIONS = { schedule: '0 7 * * *', timeZone: TIME_ZONE, region: REGION, timeoutSeconds: 540, memory: '256MiB' as const, secrets: [matrixAdminToken, ...SRV_SECRETS, stripeSecretKey] };
export const EVENING_OPTIONS = { schedule: '50 23 * * *', timeZone: TIME_ZONE, region: REGION, timeoutSeconds: 300 };
export const HALF_HOURLY_OPTIONS = { schedule: '*/30 * * * *', timeZone: TIME_ZONE, region: REGION, timeoutSeconds: 540, memory: '512MiB' as const, secrets: [...new Set([...EXTDOC_SECRETS, ...CALSYNC_SECRETS]), 'SENTRY_FUNCTIONS_DSN'] };

export const nightlyMaintenance = onSchedule(NIGHTLY_OPTIONS, async () => {
  await runJobs('nightlyMaintenance', NIGHTLY_JOBS);
});

export const morningJobs = onSchedule(MORNING_OPTIONS, async (event) => {
  // the scheduled instant, so a late start still sees the day it was scheduled for (monthlyBilling's `when`)
  const scheduled = new Date(event.scheduleTime);
  await runJobs('morningJobs', MORNING_JOBS, Number.isNaN(scheduled.getTime()) ? new Date() : scheduled);
});

export const eveningJobs = onSchedule(EVENING_OPTIONS, async () => {
  await runJobs('eveningJobs', EVENING_JOBS);
});

export const halfHourlyJobs = onSchedule(HALF_HOURLY_OPTIONS, async (event) => {
  const scheduled = new Date(event.scheduleTime);
  await runJobs('halfHourlyJobs', HALF_HOURLY_JOBS, Number.isNaN(scheduled.getTime()) ? new Date() : scheduled);
});
