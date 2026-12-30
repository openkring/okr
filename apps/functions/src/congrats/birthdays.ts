import { randomUUID } from 'node:crypto';
import { logger } from 'firebase-functions/v2';
import { getFirestore } from 'firebase-admin/firestore';
import type { Firestore } from 'firebase-admin/firestore';

import {
  AddressCollection, AppConfigCollection, CongratsCollection, CongratsModel, CongratsTemplateCollection, CongratsTemplateFile, CongratsTemplateModel,
  MembershipCollection, PersonCollection, UserCollection,
} from '@okr/shared-models';
import { addDuration, birthdayInYear, fillCongratsText, getFullName, isActiveMembership, templateFileFor, zurichStoreDate, zurichStoreDateTime } from '@okr/shared-util-core';

import { safeErrorCode } from '../_shared/error-code';
import { privateBucket } from '../_storage/private-bucket';
import { congratsFolder } from './access';

const MAX_DAYS = 7;
const ALREADY_EXISTS = 6; // gRPC status

export interface BirthdayPerson {
  key: string;
  firstName: string;
  lastName: string;
  gender?: string;
}

/** The days to process, oldest first: since the last run, at most a week; only today after switching on. */
export function birthdayDays(lastRun: string, today: string): string[] {
  if (lastRun === '') return [today];
  const days: string[] = [];
  for (let back = MAX_DAYS - 1; back >= 0; back--) {
    const day = addDuration(today, { days: -back });
    if (day > lastRun) days.push(day);
  }
  return days;
}

/** The fixed key of a birthday card: a repeated run cannot make a second one. */
export function birthdayCardKey(tenantId: string, personKey: string, day: string): string {
  return `${tenantId}_birthday_${personKey}_${day.substring(0, 4)}`;
}

/** The card of one person, already delivered: it belongs to nobody else. */
export function buildTemplateCard(template: CongratsTemplateModel, person: BirthdayPerson, day: string, file?: CongratsTemplateFile): Omit<CongratsModel, 'okey'> {
  const { okey: _okey, ...empty } = new CongratsModel(template.tenants[0]);
  return {
    ...empty,
    authorName: template.senderName,
    recipientKey: person.key,
    recipientName: getFullName(person.firstName, person.lastName),
    date: day,
    createdAt: zurichStoreDateTime(),
    title: fillCongratsText(template.title, person),
    text: fillCongratsText(template.text, person),
    design: template.design,
    sound: template.sound,
    linkUrl: template.linkUrl,
    linkLabel: template.linkLabel,
    filePath: file?.filePath ?? '',
    fileName: file?.fileName ?? '',
    fileType: file?.fileType ?? '',
    delivered: true,
    templateKey: template.okey,
    showUntil: addDuration(day, { days: 7 }),
  };
}

/** Stores a card with its own copy of the drawing, so that it survives a change of the template. */
export async function storeTemplateCard(db: Firestore, template: CongratsTemplateModel, person: BirthdayPerson, day: string, key: string, showUntil: string): Promise<void> {
  const source = templateFileFor(template, person.gender);
  let file = source;
  if (source) {
    const extension = source.filePath.substring(source.filePath.lastIndexOf('.') + 1);
    file = { ...source, filePath: `${congratsFolder(template.tenants[0], key)}${randomUUID()}.${extension}` };
    await privateBucket().file(source.filePath).copy(privateBucket().file(file.filePath));
  }
  try {
    await db.collection(CongratsCollection).doc(key).create({ ...buildTemplateCard(template, person, day, file), showUntil });
  } catch (error) {
    if (file) await privateBucket().file(file.filePath).delete({ ignoreNotFound: true });
    throw error;
  }
}

/**
 * Makes the birthday cards of every app whose template is switched on (spec 1.251 §9), for active members with a login.
 * The date of birth is read here only and never stored. `lastRun` moves on only when no card failed; the fixed keys
 * make the repetition harmless. Logs hold numbers only: a card key contains the key of its person.
 */
export async function runCongratsBirthdays(now: Date = new Date(), db: Firestore = getFirestore()): Promise<void> {
  const today = zurichStoreDate(now);
  const due: { template: CongratsTemplateModel; days: string[] }[] = [];
  for (const doc of (await db.collection(CongratsTemplateCollection).get()).docs) {
    const template = { ...doc.data(), okey: doc.id } as CongratsTemplateModel;
    if (template.isArchived) continue;
    if (template.isActive !== true) {
      if (template.lastRun) await doc.ref.update({ lastRun: '' }); // switching on again starts with that day
      continue;
    }
    const days = birthdayDays(template.lastRun ?? '', today);
    if (days.length > 0) due.push({ template, days });
  }
  if (due.length === 0) return;

  const datesOfBirth = await readDatesOfBirth(db);
  for (const { template, days } of due) {
    try {
      const { created, failed } = await runTemplate(db, template, days, datesOfBirth);
      if (failed === 0) await db.collection(CongratsTemplateCollection).doc(template.okey).update({ lastRun: today });
      logger.info(`runCongratsBirthdays: ${template.okey} created ${created}, failed ${failed}`);
    } catch (error) {
      logger.error(`runCongratsBirthdays: ${template.okey} failed (${safeErrorCode(error)})`);
    }
  }
}

/** person key → date of birth */
async function readDatesOfBirth(db: Firestore): Promise<Map<string, string>> {
  const snap = await db.collection(AddressCollection).where('addressChannel', '==', 'dob').select('parentKey', 'dob', 'isArchived').get();
  const dates = new Map<string, string>();
  for (const doc of snap.docs) {
    const [type, key] = String(doc.get('parentKey') ?? '').split('.');
    const dob = String(doc.get('dob') ?? '');
    if (type === 'person' && key && dob && doc.get('isArchived') !== true) dates.set(key, dob); // an empty entry hides no date
  }
  return dates;
}

async function runTemplate(db: Firestore, template: CongratsTemplateModel, days: string[], datesOfBirth: Map<string, string>): Promise<{ created: number; failed: number }> {
  const tenantId = template.tenants[0];
  const club = (await db.collection(AppConfigCollection).doc(tenantId).get()).get('ownerOrgId') || tenantId;
  const [memberships, users] = await Promise.all([
    db.collection(MembershipCollection).where('orgKey', '==', club).where('memberModelType', '==', 'person').get(),
    db.collection(UserCollection).where('tenants', 'array-contains', tenantId).get(),
  ]);
  const withLogin = new Set(users.docs.filter(doc => doc.get('isArchived') !== true).map(doc => doc.get('personKey') as string));

  let created = 0;
  let failed = 0;
  for (const day of days) {
    const members = new Set(memberships.docs.map(doc => doc.data()).filter(m => isActiveMembership(m, day)).map(m => m['memberKey'] as string));
    for (const personKey of members) {
      if (!withLogin.has(personKey) || birthdayInYear(datesOfBirth.get(personKey) ?? '', Number(day.substring(0, 4))) !== day) continue;
      try {
        if (await greet(db, template, personKey, day)) created++;
      } catch (error) {
        failed++;
        logger.error(`runCongratsBirthdays: a card of ${template.okey} failed (${safeErrorCode(error)})`);
      }
    }
  }
  return { created, failed };
}

/** @returns false when this person gets no card from the template */
async function greet(db: Firestore, template: CongratsTemplateModel, personKey: string, day: string): Promise<boolean> {
  const tenantId = template.tenants[0];
  const key = birthdayCardKey(tenantId, personKey, day);
  const [person, cards] = await Promise.all([
    db.collection(PersonCollection).doc(personKey).get(),
    db.collection(CongratsCollection).where('recipientKey', '==', personKey).get(),
  ]);
  if (!person.exists || person.get('isArchived') === true || person.get('isDeceased') === true) return false;
  // a card somebody made for this day takes precedence
  const hasCard = cards.docs.some(doc => doc.id === key
    || (!doc.get('templateKey') && doc.get('date') === day && ((doc.get('tenants') as string[] | undefined) ?? []).includes(tenantId)));
  if (hasCard) return false;
  try {
    await storeTemplateCard(db, template,
      { key: personKey, firstName: person.get('firstName') ?? '', lastName: person.get('lastName') ?? '', gender: person.get('gender') }, day, key, addDuration(day, { days: 7 }));
    return true;
  } catch (error) {
    if ((error as { code?: unknown }).code === ALREADY_EXISTS) return false; // a parallel run was faster
    throw error;
  }
}
