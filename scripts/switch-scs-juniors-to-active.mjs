/**
 * One-off: the SCS juniors of one birth year become active members on 1 January.
 *
 * Does what the app's category change does (`MembershipService.saveMembershipCategoryChange`):
 * the junior membership ends on 31 December (`relIsLast: false`), a new active one starts on
 * 1 January, and each gets a comment. Everything goes into one batch: all or nothing.
 *
 * The trigger `onMembershipDocWritten` reacts as it does to a change made in the app: the login
 * stays as it is, and the workflow rules for `membership.categoryChanged` open their tasks.
 *
 * Usage:
 *   node scripts/switch-scs-juniors-to-active.mjs --year 2027 --born 2008 --expect 5            # dry run
 *   node scripts/switch-scs-juniors-to-active.mjs --year 2027 --born 2008 --expect 5 --apply
 *
 * Refuses unless exactly `--expect` open junior memberships match, so a second run writes nothing.
 */
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const TENANT = 'scs';
const ORG = 'scs';
const AUTHOR = 'owner_scs';
const OPEN_END = '99991231';
const FROM = 'junior';
const TO = 'active';

/** The two documents of a category change: the patch of the old membership and the new membership. */
export function categoryChange(old, year, category) {
  return {
    patch: { dateOfExit: `${year - 1}1231`, relIsLast: false },
    next: {
      ...structuredClone(old),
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

  initializeApp({ projectId: 'bkaiser-org' });
  const db = getFirestore();
  const [members, lists, authorSnap] = await Promise.all([
    db.collection('memberships').where('tenants', 'array-contains', TENANT).where('orgKey', '==', ORG).get(),
    db.collection('categories').where('name', '==', 'mcat_scs').get(),
    db.collection('users').doc(AUTHOR).get(),
  ]);
  const category = lists.docs.filter((d) => d.data().tenants?.includes(TENANT)).flatMap((d) => d.data().items).find((i) => i.name === TO);
  if (!category?.abbreviation || !category.state) throw new Error(`mcat_scs has no usable category '${TO}'`);
  if (!authorSnap.exists) throw new Error(`users/${AUTHOR} not found`);

  const olds = members.docs.filter((d) => {
    const m = d.data();
    return m.orgModelType === 'org' && m.memberModelType === 'person' && m.isArchived !== true
      && m.category === FROM && m.dateOfExit === OPEN_END && String(m.memberBirthYear) === values.born;
  });
  if (olds.length !== expected) throw new Error(`${olds.length} open ${FROM} memberships born ${values.born}, expected ${expected}: nothing written`);

  const now = new Date().toLocaleString('sv-SE', { timeZone: 'Europe/Zurich' }).replace(/\D/g, '');
  const batch = db.batch();
  for (const doc of olds) {
    const old = doc.data();
    const later = members.docs.some((d) => d.id !== doc.id && d.data().memberKey === old.memberKey
      && d.data().isArchived !== true && d.data().dateOfExit >= `${year}0101`);
    if (later || old.dateOfEntry >= `${year}0101`) throw new Error(`${doc.id}: another membership already covers ${year}: nothing written`);
    const { patch, next } = categoryChange(old, year, category);
    const ref = db.collection('memberships').doc();
    batch.update(doc.ref, patch, { lastUpdateTime: doc.updateTime });
    batch.create(ref, next);
    for (const id of [doc.id, ref.id]) batch.create(db.collection('comments').doc(), comment(authorSnap.data(), id, now));
    console.log(`${old.memberName1} ${old.memberName2}`);
    console.log(`  ${old.category}: ${old.dateOfEntry} – ${patch.dateOfExit}`);
    console.log(`  ${next.category}: ${next.dateOfEntry} – ${next.dateOfExit}, order ${next.order}, state ${next.state}, relLog ${next.relLog}`);
  }

  if (!values.apply) {
    console.log(`\nDry run: ${olds.length} memberships would change. Add --apply to write.`);
    return;
  }
  await batch.commit();
  console.log(`\nWritten: ${olds.length} memberships changed.`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
