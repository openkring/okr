import { InvitationState } from '@okr/shared-models';

/** One proposed date = one column of the poll table. `id` is the calevent okey once the poll is live. */
export interface SchedulePollColumn {
  id: string;
  startDate: string;   // StoreDate yyyyMMdd
  startTime: string;   // HH:mm, '' = full day (DEFAULT_TIME)
  /** Text column: the header text shown instead of the date. Its calevent is dated today but hidden from every calendar. */
  columnLabel?: string;
  /** Series view only: the current user may not answer this occurrence (closed event, no invitation). */
  locked?: boolean;
}

/** One member = one row. `responses` maps a column id to that member's answer. */
export interface SchedulePollRow {
  key: string;         // personKey
  firstName: string;
  lastName: string;
  responses: Record<string, InvitationState>;
  /** Free text the member added to their answers — stored on each of their invitations (`notes`). */
  comment?: string;
}

/**
 * The whole table as one editable model. `rows[0]` is always the current user — the only row the
 * form ever writes to. `isDraft` switches the form between building a poll and answering one.
 */
export interface SchedulePollFormData {
  name: string;
  description: string;
  columns: SchedulePollColumn[];
  rows: SchedulePollRow[];
  isDraft: boolean;
  /**
   * 'Mehrere Termine festlegen': the organizer may confirm SEVERAL columns when closing the poll,
   * and the winners stay linked as one (rule-less) series. false = 'Ein Termin suchen', the v1
   * behaviour: exactly one winner, every other proposal deleted. Chosen in the draft, then frozen
   * onto every proposed calevent as `pollMultiSelect`.
   */
  multiSelect: boolean;
  /**
   * Series view only (spec 1.226): the read-only first row «Organisator» — column id → organiser names, for the
   * occurrences that show their organiser (`showOrganiserOnSeries`). Absent = no such row.
   */
  organiserRow?: Record<string, string>;
}
