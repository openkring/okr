import {
  DEFAULT_COUNTRY, DEFAULT_DATE, DEFAULT_EMAIL, DEFAULT_GENDER, DEFAULT_ID, DEFAULT_INDEX,
  DEFAULT_KEY, DEFAULT_NAME, DEFAULT_NOTES, DEFAULT_PHONE, DEFAULT_TAGS, DEFAULT_TENANTS
} from '@okr/shared-constants';
import { OkrModel, SearchableModel, TaggedModel, TypedProperty } from './base.model';
import { AvatarInfo } from './avatar-info';

export class ApplicationModel implements OkrModel, SearchableModel, TaggedModel {
  // base
  public okey = DEFAULT_KEY;
  public tenants: string[] = DEFAULT_TENANTS;
  public isArchived = false;
  public index = DEFAULT_INDEX;
  public tags = DEFAULT_TAGS;
  public notes = DEFAULT_NOTES;

  // applicant — person data
  public firstName = DEFAULT_NAME;
  public lastName = DEFAULT_NAME;
  public gender: 'male' | 'female' = DEFAULT_GENDER as 'male' | 'female';
  public dateOfBirth = DEFAULT_DATE;
  public ssnId = DEFAULT_ID;

  // applicant — contact channels
  public email = DEFAULT_EMAIL;
  public phone = DEFAULT_PHONE;

  // applicant — address
  public streetName = DEFAULT_NAME;
  public streetNumber = '';
  public zipCode = '';
  public city = '';
  public countryCode = DEFAULT_COUNTRY;

  // parent contact — youth only
  public parentFirstName = DEFAULT_NAME;
  public parentLastName = DEFAULT_NAME;
  public parentEmail = DEFAULT_EMAIL;
  public parentPhone = DEFAULT_PHONE;

  // application
  public applicationAs: ApplicationKind = 'adult';
  public state: ApplicationState = 'open';
  public applicationFor: ApplicationFor = 'membership';

  // form-builder answers that are not model fields (e.g. SCS rowingExperience); generic, no tenant-specific fields
  public properties: TypedProperty[] = [];

  // course (spec 1.152); all optional on read → `?? ''`
  public courseKey = ''; // CourseModel.okey the application is on; '' = none
  // the applicant's own course answer (written by the course callables); `state` is what the back office sees
  public courseState: ApplicationCourseState = ''; // '' | registered | invited | accepted | declined
  public invitedAt = ''; // StoreDateTime of the last invitation
  public answeredAt = ''; // StoreDateTime of the last answer

  // workflow bookkeeping
  public submittedAt = '';
  public reviewedAt = ''; // legacy (state 'reviewing', before 2026-12): no longer written
  public closedAt = '';
  public reviewer: AvatarInfo | undefined; // legacy: «Verantwortlich» is the assignee of the task `taskKey`
  public closeReason = '';
  public personKey = DEFAULT_KEY;
  public taskKey = DEFAULT_KEY;

  constructor(tenantId: string) {
    this.tenants = [tenantId];
  }
}

export const ApplicationCollection = 'applications';
export const ApplicationModelName = 'application';

/**
 * Where an application stands (2026-12-14): open → (waitlist) → invited → inCourse → admitted, or ended.
 * `closed.aborted` = the club ended it (or the applicant dropped out of the course);
 * `closed.declined` = the applicant withdrew. A membership without a course goes straight to admitted.
 */
export type ApplicationState =
  | 'open'
  | 'waitlist'
  | 'invited'
  | 'inCourse'
  | 'admitted'
  | 'closed.aborted'
  | 'closed.declined';

export const APPLICATION_STATE_VALUES: ApplicationState[] = [
  'open', 'waitlist', 'invited', 'inCourse', 'admitted', 'closed.aborted', 'closed.declined'
];

/** The states before 2026-12-14; still read from unmigrated documents and older clients (see normalizeApplicationState). */
export type LegacyApplicationState = 'applied' | 'reviewing' | 'closed.approved' | 'closed.cancelled' | 'closed.denied';

export type ApplicationKind = 'youth' | 'adult' | 'transfer';
export const APPLICATION_KIND_VALUES: ApplicationKind[] = ['youth', 'adult', 'transfer'];

export type ApplicationFor = 'membership' | 'course';
export const APPLICATION_FOR_VALUES: ApplicationFor[] = ['membership', 'course'];

export type ApplicationCourseState = '' | 'registered' | 'invited' | 'accepted' | 'declined';
export const APPLICATION_COURSE_STATE_VALUES: ApplicationCourseState[] = ['', 'registered', 'invited', 'accepted', 'declined'];
