import { enforce, omitWhen, staticSuite, test } from 'vest';

import { SchedulePollFormData } from './schedule-poll.model';

/**
 * Creating, answering and closing a poll each write one document per column in ONE commit, and the
 * security rules are evaluated for all of them together. firestore-rules-tests/rules.test.py proves
 * 20 columns for each of the three; raise POLL_COLUMNS there before raising this number (and the
 * number in the `schedulePollColumnsMax` texts).
 */
export const MAX_SCHEDULE_POLL_COLUMNS = 20;

/**
 * The time a date proposal starts with once 'Zeit angeben' is ticked. Only the FIRST entry uses it —
 * every later one inherits the time of the previous entry (see SchedulePollForm.openPicker).
 */
export const DEFAULT_POLL_TIME = '07:00';

/**
 * Only the draft phase validates anything: once the poll is live the columns are frozen and the
 * member is merely toggling cells, which can never be invalid.
 */
export const schedulePollValidations = staticSuite((model: SchedulePollFormData) => {
  omitWhen(!model.isDraft, () => {
    // bare key: ErrorNote resolves it as 'validation.<key>' in the main bundle
    test('name', 'schedulePollNameMandatory', () => {
      enforce(model.name).isNotEmpty();
    });
    test('columns', 'schedulePollColumnsMandatory', () => {
      enforce(model.columns.length).greaterThan(0);
    });
    test('columns', 'schedulePollColumnsMax', () => {
      enforce(model.columns.length).lessThanOrEquals(MAX_SCHEDULE_POLL_COLUMNS);
    });
  });
});
