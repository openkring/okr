import { MembershipModel } from '@okr/shared-models';
import { fill, getAgeFromBirthYear, getFullName, getYearFromDate, isOngoing, ReportFinding } from '@okr/shared-util-core';

import { getMembershipCategoryChanges } from './membership.util';

/**
 * Already-translated templates. These utils are pure and cannot translate, so the caller resolves the
 * i18n keys and passes the strings in. Placeholders use single braces (see `fill`).
 */
export interface OldJuniorTexts {
  /** `{birthYear}`, `{age}` */
  detail: string;
  /** shown instead of the detail when the member has no birth year */
  nodob: string;
}

export interface NoTeamTexts {
  /** `{birthYear}` */
  detail: string;
}

/** The tag that marks a group as a team (idea 2.133 / 2.173: no schema change, just a tag). */
export const TEAM_TAG = 'team';

/** The keys of the groups tagged `team`. Tags are a comma-separated list; the match is exact, ignoring case. */
export function teamGroupKeys(groups: { okey: string, tags?: string }[]): Set<string> {
  return new Set(groups
    .filter(g => (g.tags ?? '').split(',').some(t => t.trim().toLowerCase() === TEAM_TAG))
    .map(g => g.okey));
}

/**
 * Active members of the given org who are in no team: no current membership in a group of `teamKeys`.
 * A group membership counts while it has no exit date or one on/after `today` (yyyymmdd).
 * The memberships must be tenant-scoped by the caller's query and include the group memberships.
 */
export function noTeamFindings(
  memberships: MembershipModel[],
  orgKey: string,
  teamKeys: Set<string>,
  today: string,
  texts: NoTeamTexts,
): ReportFinding[] {
  const inTeam = new Set<string>();
  for (const m of memberships) {
    if (m.orgModelType !== 'group' || !teamKeys.has(m.orgKey)) continue;
    if (m.dateOfExit && !isOngoing(m.dateOfExit) && m.dateOfExit < today) continue;
    inTeam.add(m.memberKey);
  }
  const seen = new Set<string>();
  const members: MembershipModel[] = [];
  for (const m of memberships) {
    if (m.orgKey !== orgKey || m.memberModelType !== 'person' || m.state !== 'active' || m.relIsLast !== true) continue;
    if (inTeam.has(m.memberKey) || seen.has(m.memberKey)) continue;
    seen.add(m.memberKey);
    members.push(m);
  }
  // by last name, then first name, as the member lists sort
  members.sort((a, b) => a.memberName2.localeCompare(b.memberName2, 'de') || a.memberName1.localeCompare(b.memberName1, 'de'));
  return members.map(m => ({
    id: m.okey,
    title: getFullName(m.memberName1, m.memberName2),
    detail: m.memberBirthYear ? fill(texts.detail, { birthYear: m.memberBirthYear }) : undefined,
    url: memberUrl(m.memberKey),
  }));
}

export interface CategoryChangeTexts {
  /** `{date}`, `{oldCategory}`, `{newCategory}` */
  detail: string;
}

/** The member's detail page; the key is encoded because it ends up in a route segment. */
function memberUrl(memberKey: string): string {
  return `/person/${encodeURIComponent(memberKey)}`;
}

/**
 * Juniors of the given org that are older than `age` at `refDate` (or have no known birth year).
 * The age counts by birth year, so only the year of `refDate` matters for it.
 * Reads the year-precision replica `memberBirthYear` (spec 1.19 D-P4-9): never pad a year into a date.
 * The memberships must already be tenant-scoped by the caller's query.
 */
export function oldJuniorFindings(
  memberships: MembershipModel[],
  orgKey: string,
  /** the day of the reassignment (StoreDate) */
  refDate: string,
  /** StoreDate; whoever has left by today needs no reassignment, even with an earlier `refDate` */
  today: string,
  texts: OldJuniorTexts,
  age = 18,
): ReportFinding[] {
  const refYear = getYearFromDate(refDate);
  const openFrom = refDate > today ? refDate : today;
  const findings: ReportFinding[] = [];
  for (const m of memberships) {
    if (m.category !== 'junior' || m.orgKey !== orgKey || m.relIsLast !== true) continue;
    // only memberships that are still open: no exit date recorded (empty/undefined), or an exit on/after both the reference date and today.
    if (m.dateOfExit && !isOngoing(m.dateOfExit) && m.dateOfExit < openFrom) continue;
    const memberAge = getAgeFromBirthYear(m.memberBirthYear, refYear);
    if (memberAge >= 0 && memberAge <= age) continue;
    findings.push({
      id: m.okey,
      title: getFullName(m.memberName1, m.memberName2),
      detail: memberAge < 0 ? texts.nodob : fill(texts.detail, { birthYear: m.memberBirthYear, age: memberAge }),
      url: memberUrl(m.memberKey),
    });
  }
  return findings;
}

/** The distinct exit years (yyyy) of the org's memberships, newest first. Open exits (9999) count too. */
export function exitYears(memberships: MembershipModel[], orgKey: string): string[] {
  const years = new Set<string>();
  for (const m of memberships) {
    if (m.orgKey !== orgKey || !m.dateOfExit || m.dateOfExit.length < 4) continue;
    if (m.dateOfExit.startsWith('9999')) continue;
    years.add(m.dateOfExit.substring(0, 4));
  }
  return [...years].sort((a, b) => b.localeCompare(a));
}

/** Members whose membership category changed in `year` (yyyy): one finding per change. */
export function categoryChangeFindings(
  memberships: MembershipModel[],
  orgKey: string,
  year: string,
  texts: CategoryChangeTexts,
): ReportFinding[] {
  return getMembershipCategoryChanges(memberships, orgKey, parseInt(year, 10)).map(c => ({
    id: `${c.memberKey}:${c.dateOfChange}`,
    title: getFullName(c.memberName1, c.memberName2),
    detail: fill(texts.detail, { date: c.dateOfChange, oldCategory: c.oldCategory, newCategory: c.newCategory }),
    url: memberUrl(c.memberKey),
  }));
}
