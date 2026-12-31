import { captureMessage } from '@sentry/angular';

import { PostalAction, postalFailureReport } from '@okr/subject-address-util';

/** Reports an unexpected failure of a postal callable to Sentry: warn() alone never reaches it. Carries no address data. */
export function reportPostalFailure(action: PostalAction, error: unknown): void {
  const report = postalFailureReport(action, error);
  if (report) captureMessage(report.message, { level: 'error', tags: report.tags });
}
