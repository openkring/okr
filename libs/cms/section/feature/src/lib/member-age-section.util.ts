import { MembershipModel } from '@okr/shared-models';
import { getAgeFromBirthYear } from '@okr/shared-util-core';
import { hasMembershipEnded, hasMembershipStarted } from '@okr/relationship-membership-util';

export type AgeRow = { label: string; male: number; female: number; total: number };

const AGE_BUCKETS: Array<{ label: string; test: (age: number) => boolean }> = [
  { label: '< 20',  test: (a) => a < 20 },
  { label: '20–30', test: (a) => a >= 20 && a <= 30 },
  { label: '31–40', test: (a) => a >= 31 && a <= 40 },
  { label: '41–50', test: (a) => a >= 41 && a <= 50 },
  { label: '51–60', test: (a) => a >= 51 && a <= 60 },
  { label: '61–70', test: (a) => a >= 61 && a <= 70 },
  { label: '71–80', test: (a) => a >= 71 && a <= 80 },
  { label: '81–90', test: (a) => a >= 81 && a <= 90 },
  { label: '> 90',  test: (a) => a > 90 },
];

/**
 * Counts the current person members of an org per age group and gender, followed by a `Total` row.
 * The age goes by birth year (`memberBirthYear`): the full date of birth is not on the membership.
 * Members without a birth year are left out.
 * The input is typed from MembershipModel so that a removed field breaks the build.
 */
export function buildAgeRows(
  memberships: Pick<MembershipModel, 'memberBirthYear' | 'memberType' | 'memberModelType' | 'relIsLast' | 'dateOfEntry' | 'dateOfExit'>[],
  today: string
): AgeRow[] {
  // Age stats are person-only (age/gender are person attributes); skip org/group members.
  const active = memberships.filter(m => m.memberModelType === 'person' && hasMembershipStarted(m, today) && !hasMembershipEnded(m, today));
  const refYear = Number(today.substring(0, 4));
  const rows: AgeRow[] = AGE_BUCKETS.map(bucket => {
    let male = 0;
    let female = 0;
    for (const m of active) {
      const age = getAgeFromBirthYear(m.memberBirthYear, refYear);
      if (age < 0 || !bucket.test(age)) continue;
      if (m.memberType === 'male') male++;
      else if (m.memberType === 'female') female++;
    }
    return { label: bucket.label, male, female, total: male + female };
  });
  const totals = rows.reduce(
    (acc, r) => ({ label: 'Total', male: acc.male + r.male, female: acc.female + r.female, total: acc.total + r.total }),
    { label: 'Total', male: 0, female: 0, total: 0 }
  );
  return [...rows, totals];
}
