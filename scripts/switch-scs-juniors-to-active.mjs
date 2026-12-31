/**
 * One-off: the SCS juniors of one birth year become active members on 1 January, in SCS and SRV.
 *
 * SCS and existing SRV memberships: does what the app's category change does
 * (`MembershipService.saveMembershipCategoryChange`): the junior membership ends on 31 December
 * (`relIsLast: false`), a new active one starts on 1 January, and each gets a comment.
 * No SRV membership yet: a new active one starts on 1 January, without a member number
 * (`memberId`), which SwissRowing assigns.
 * Everything goes into one batch: all or nothing.
 *
 * The trigger `onMembershipDocWritten` reacts to the SCS part as it does to a change made in the
 * app: the login stays as it is, and the workflow rules for `membership.categoryChanged` open
 * their tasks. SRV is not the default org, so its memberships touch neither.
 *
 * Usage:
 *   node scripts/switch-scs-juniors-to-active.mjs --year 2027 --born 2008 --expect 5            # dry run
 *   node scripts/switch-scs-juniors-to-active.mjs --year 2027 --born 2008 --expect 5 --apply
 *
 * Refuses unless exactly `--expect` persons match. Memberships that are already switched are
 * skipped, so a second run writes nothing.
 */
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const TENANT = 'scs';
const CLUB = 'scs';
const FEDERATION = 'srv';
const AUTHOR = 'owner_scs';
const OPEN_END = '99991231';
const FROM = 'junior';
const TO = 'active';

/** Same format as `getMembershipIndex`. */
function indexOf(m) {
  return [['mn', `${m.memberName1} ${m.memberName2}`], ['mk', m.memberKey], ['ok', m.orgKey], ['on', m.orgName], ['nn', m.memberNickName]]
    .filter(([, value]) => value).map(([key, value]) => `${key}:${value}`).join(' ');
}

/** The two documents of a category change: the patch of the old membership and the new membership. */
export function categoryChange(old, year, category) {
  const index = indexOf(old);
  return {
    patch: { dateOfExit: `${year - 1}1231`, relIsLast: false, index },
    next: {
      ...structuredClone(old),
      index,
      category: category.name,
      state: category.state,
      dateOfEntry: `${year}0101`,
      dateOfExit: OPEN_END,
      order: (old.order ?? 0) + 1,
      relIsLast: true,
      relLog: [old.relLog, `${year}0101:${category.abbreviation}`].filter(Boolean).join(','),
    },
  };
}

/** A first membership in `org`, with the person's fields taken from their club membership. */
export function firstMembership(club, org, year, category) {
  const membership = {
    tenants: [TENANT],
    isArchived: false,
    tags: '',
    notes: '',
    memberKey: club.memberKey,
    memberName1: club.memberName1,
    memberName2: club.memberName2,
    memberModelType: club.memberModelType,
    memberType: club.memberType,
    memberNickName: club.memberNickName ?? '',
    memberAbbreviation: club.memberAbbreviation ?? '',
    memberZipCode: club.memberZipCode ?? '',
    memberBexioId: club.memberBexioId ?? '',
    memberBirthYear: club.memberBirthYear,
    memberDeathYear: '',
    memberIsDeceased: false,
    memberId: '',
    orgKey: org.key,
    orgName: org.name,
    orgModelType: 'org',
    orgFunction: '',
    category: category.name,
    state: category.state,
    dateOfEntry: `${year}0101`,
    dateOfExit: OPEN_END,
    order: 1,
    relIsLast: true,
    relLog: `${year}0101:${category.abbreviation}`,
    rebate: 0,
    rebateReason: 'none',
  };
  return { ...membership, index: indexOf(membership) };
}

function comment(author, parentId, now) {
  const parentKey = `memberships.${parentId}`;
  return {
    authorKey: AUTHOR,
    authorName: `${author.firstName} ${author.lastName}`,
    creationDateTime: now,
    parentKey,
    description: `${FROM} -> ${TO}`,
    attachmentKeys: [],
    isArchived: false,
    tenants: [TENANT],
    tags: '',
    index: `ak:${AUTHOR}, d:${now}, pk:${parentKey}`,
  };
}

async function main() {
  const { values } = parseArgs({
    options: { year: { type: 'string' }, born: { type: 'string' }, expect: { type: 'string' }, apply: { type: 'boolean', default: false } },
  });
  const year = Number(values.year);
  const expected = Number(values.expect);
  if (!/^\d{4}$/.test(values.year ?? '') || !/^\d{4}$/.test(values.born ?? '') || !(expected > 0)) {
    throw new Error('Usage: --year <yyyy> --born <yyyy> --expect <n> [--apply]');
  }
  const firstDay = `${year}0101`;

  initializeApp({ projectId: 'bkaiser-org' });
  const db = getFirestore();
  const membershipsOf = async (orgKey) => (await db.collection('memberships')
    .where('tenants', 'array-contains', TENANT).where('orgKey', '==', orgKey).get()).docs
    .filter((d) => d.data().orgModelType === 'org' && d.data().memberModelType === 'person' && d.data().isArchived !== true);
  const categoryOf = async (listName) => {
    const lists = await db.collection('categories').where('name', '==', listName).get();
    const item = lists.docs.filter((d) => d.data().tenants?.includes(TENANT)).flatMap((d) => d.data().items).find((i) => i.name === TO);
    if (!item?.abbreviation || !item.state) throw new Error(`${listName} has no usable category '${TO}'`);
    return item;
  };
  const [clubDocs, federationDocs, clubCategory, federationCategory, federationSnap, authorSnap] = await Promise.all([
    membershipsOf(CLUB), membershipsOf(FEDERATION), categoryOf('mcat_scs'), categoryOf('mcat_srv'),
    db.collection('orgs').doc(FEDERATION).get(), db.collection('users').doc(AUTHOR).get(),
  ]);
  if (!authorSnap.exists) throw new Error(`users/${AUTHOR} not found`);
  if (!federationSnap.data()?.name) throw new Error(`orgs/${FEDERATION} not found`);
  const federation = { key: FEDERATION, name: federationSnap.data().name };

  const isOpenJunior = (m) => m.category === FROM && m.dateOfExit === OPEN_END;
  const isSwitched = (m) => m.category === TO && m.dateOfEntry === firstDay && m.dateOfExit === OPEN_END;
  // the persons: open club juniors of that year, or already switched by an earlier run
  const club = clubDocs.filter((d) => String(d.data().memberBirthYear) === values.born
    && (isOpenJunior(d.data()) || (isSwitched(d.data()) && (d.data().order ?? 1) > 1)));
  const persons = new Set(club.map((d) => d.data().memberKey));
  if (club.length !== expected || persons.size !== expected) {
    throw new Error(`${club.length} club memberships of ${persons.size} persons born ${values.born}, expected ${expected}: nothing written`);
  }

  const now = new Date().toLocaleString('sv-SE', { timeZone: 'Europe/Zurich' }).replace(/\D/g, '');
  const batch = db.batch();
  const count = { changed: 0, created: 0, skipped: 0 };
  const change = (doc, category) => {
    const old = doc.data();
    if (isSwitched(old)) {
      count.skipped++;
      return `${old.orgKey}: already ${TO} from ${firstDay}`;
    }
    if (!isOpenJunior(old) || old.dateOfEntry >= firstDay) throw new Error(`memberships/${doc.id}: not an open ${FROM} membership from before ${year}: nothing written`);
    const { patch, next } = categoryChange(old, year, category);
    const ref = db.collection('memberships').doc();
    batch.update(doc.ref, patch, { lastUpdateTime: doc.updateTime });
    batch.create(ref, next);
    for (const id of [doc.id, ref.id]) batch.create(db.collection('comments').doc(), comment(authorSnap.data(), id, now));
    count.changed++;
    return `${old.orgKey}: ${old.category} ${old.dateOfEntry}–${patch.dateOfExit}, then ${next.category} from ${next.dateOfEntry}, no. ${next.memberId || '-'}, relLog ${next.relLog}`;
  };

  for (const doc of club) {
    const m = doc.data();
    console.log(`${m.memberName1} ${m.memberName2}`);
    console.log(`  ${change(doc, clubCategory)}`);
    const current = federationDocs.filter((d) => d.data().memberKey === m.memberKey && d.data().dateOfExit >= firstDay);
    if (current.length > 1) throw new Error(`${current.length} open ${FEDERATION} memberships: nothing written`);
    if (current.length === 1) {
      console.log(`  ${change(current[0], federationCategory)}`);
    } else {
      const next = firstMembership(m, federation, year, federationCategory);
      batch.create(db.collection('memberships').doc(), next);
      count.created++;
      console.log(`  ${next.orgKey}: NEW ${next.category} from ${next.dateOfEntry}, no. -, relLog ${next.relLog}`);
    }
  }

  const summary = `${count.changed} memberships switched, ${count.created} added, ${count.skipped} already done`;
  if (!values.apply) {
    console.log(`\nDry run: ${summary}. Add --apply to write.`);
    return;
  }
  if (count.changed + count.created > 0) await batch.commit();
  console.log(`\nWritten: ${summary}.`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
