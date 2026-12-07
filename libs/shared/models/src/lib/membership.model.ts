import { DEFAULT_DATE, DEFAULT_GENDER, DEFAULT_ID, DEFAULT_INDEX, DEFAULT_KEY, DEFAULT_MCAT, DEFAULT_MSTATE, DEFAULT_NAME, DEFAULT_NOTES, DEFAULT_TAGS, DEFAULT_TENANTS } from '@okr/shared-constants';
import { OkrModel, SearchableModel, TaggedModel } from './base.model';

/**
 * A membership of a person or organization in a group or organization.
 *
 * Person|Org|Group      isMemberOf/hasMember                 Org|Group
 *
 * MemberType: Active, Passive, Honorary, Junior, Candidate, Double
 * Membership can build Hierarchies or OrgCharts: org -> org -> group -> person
 *
 * Examples:
 * - membership in a club
 */
export class MembershipModel implements OkrModel, SearchableModel, TaggedModel {
  // base
  public okey = DEFAULT_KEY;
  public tenants: string[] = DEFAULT_TENANTS;
  public isArchived = false;
  public index = DEFAULT_INDEX;
  public tags = DEFAULT_TAGS;
  public notes = DEFAULT_NOTES;

  // member (we deliberately do not use a nested object here to simplify queries)
  public memberKey = DEFAULT_KEY;
  public memberName1 = DEFAULT_NAME; // e.g. firstname of person
  public memberName2 = DEFAULT_NAME; // e.g. lastname or company name
  public memberModelType: 'person' | 'org' | 'group' = 'person';
  public memberType = DEFAULT_GENDER;

  public memberNickName = DEFAULT_NAME;
  public memberAbbreviation = '';
  public memberBirthYear = ''; // YYYY — degraded-precision dob replica (spec 1.19); memberDateOfBirth was stripped in Phase 4
  // degraded-precision dod replicas (spec 1.19); memberDateOfDeath was stripped for the
  // same reason as memberDateOfBirth. For an org member they mean "liquidated".
  // Written together: memberDeathYear is '' exactly when memberIsDeceased is false.
  public memberIsDeceased = false;
  public memberDeathYear = ''; // YYYY — carries the year filter of the deceased list
  public memberZipCode = '';
  public memberBexioId = DEFAULT_ID;
  public memberId = DEFAULT_ID;

  // object = the membership organization
  public orgKey = DEFAULT_KEY;
  public orgName = DEFAULT_NAME;
  public orgModelType: 'org' | 'group' = 'org';

  // membership
  public dateOfEntry = DEFAULT_DATE;
  public dateOfExit = DEFAULT_DATE;
  public category = DEFAULT_MCAT;
  public state = DEFAULT_MSTATE;
  public orgFunction = '';

  public order = 1; // timely sequence of the same membership e.g. J -> A -> P
  public relLog = ''; // log of changes e.g.  20200715:K->A->P
  public relIsLast = true; // is this the last membership of the same kind ? (building a linked list of memberships, ordered by priority)

  /**
   * Manual position of the member within its group (group memberships only), set by dragging the group's member list
   * (group admins and admins). Ascending; absent on legacy docs = after the sorted ones, by memberName2 as before.
   * Drives the order of the group's people sections in the app and on the website. Lesen als `sortOrder ?? undefined`.
   */
  public sortOrder?: number;

  public rebate = 0;
  /**
   * The name of an item of the tenant's `rebate_reason` category list (RebateReasonCategoryName), or
   * 'none'. Tenants without such a list fall back to REBATE_REASON_VALUES (the scs reasons).
   */
  public rebateReason = 'none';

  /**
   * Nur Pinnwand-Mitgliedschaften: die Person hat die Pinnwand selbst verlassen. Steht auf
   * der BEENDETEN Mitgliedschaft und haelt den Abgleich davon ab, sie wieder aufzunehmen;
   * `joinPinboard` setzt es zurueck. Lesen als `isOptedOut ?? false`.
   */
  public isOptedOut = false;

  constructor(tenantId: string) {
    this.tenants = [tenantId];
  }
}

export const MembershipCollection = 'memberships';
export const MembershipModelName = 'membership';

/** The built-in rebate reasons: the fallback when a tenant has no `rebate_reason` category list. */
export type REBATE_REASON = 'edu' | 'family' | 'custom' | 'hardship' | 'support' | 'none';
export const REBATE_REASON_VALUES = ['edu', 'family', 'custom', 'hardship', 'support'] as const satisfies REBATE_REASON[];
/** The per-tenant category list of rebate reasons; its item names are stored in MembershipModel.rebateReason. */
export const RebateReasonCategoryName = 'rebate_reason';
