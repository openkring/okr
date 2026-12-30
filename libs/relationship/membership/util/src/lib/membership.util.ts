import { DEFAULT_ADDRESS_USAGE, DEFAULT_CITY, DEFAULT_COUNTRY, DEFAULT_DATE, DEFAULT_EMAIL, DEFAULT_GENDER, DEFAULT_ID, DEFAULT_KEY, DEFAULT_MCAT, DEFAULT_NAME, DEFAULT_NOTES, DEFAULT_ORG_TYPE, DEFAULT_PHONE, DEFAULT_STREETNAME, DEFAULT_STREETNUMBER, DEFAULT_TAGS, DEFAULT_URL, DEFAULT_ZIP, END_FUTURE_DATE_STR } from '@okr/shared-constants';
import { AddressModel, AvatarInfo, CategoryItemModel, CategoryListModel, GroupModel, GroupModelName, MembershipModel, MoneyModel, OrgModel, OrgModelName, PersonModel, PersonModelName } from '@okr/shared-models';
import { addIndexElement, convertDateFormatToString, DateFormat, defaultItemName, die, getBirthYear, getStoreDateYear, getTodayStr, isAfterDate } from '@okr/shared-util-core';
import { AhvFormat, formatAhv } from '@okr/shared-util-angular';

import { createFavoriteEmailAddress, createFavoritePhoneAddress, createFavoritePostalAddress, createFavoriteWebAddress } from '@okr/subject-address-util';

import { CategoryChangeFormModel } from './category-change-form.model';
import { MEMBER_NEW_FORM_SHAPE, MemberNewFormModel } from './member-new-form.model';

export function createGroupMembership(group: GroupModel, person: PersonModel, tenantId: string, birthYear = ''): MembershipModel {
  const membership = new MembershipModel(tenantId);
  membership.memberKey = person.okey;
  membership.memberName1 = person.firstName;
  membership.memberName2 = person.lastName;
  membership.memberModelType = 'person';
  membership.memberType = person.gender;
  // person.dateOfBirth was stripped (spec 1.19 Phase 4) — callers pass the birth
  // year from the vault/an existing membership when they have it.
  membership.memberBirthYear = birthYear;
  membership.memberIsDeceased = person.isDeceased ?? false;
  membership.memberDeathYear = person.deathYear ?? '';
  membership.memberZipCode = person.favZipCode;
  membership.memberBexioId = person.bexioId;
  membership.memberNickName = person.nickname ?? '';
  membership.orgKey = group.okey ?? DEFAULT_KEY;
  membership.orgName = group.name ?? DEFAULT_NAME;
  membership.orgModelType = 'group';
  membership.dateOfEntry = getTodayStr();
  membership.dateOfExit = END_FUTURE_DATE_STR;
  membership.index = getMembershipIndex(membership);
  membership.order = 1; // default priority for the first membership
  membership.relIsLast = true; // this is the last membership of this person in
  return membership;
}

export function newMembershipForPerson(person: PersonModel, orgKey: string, orgName: string, membershipCategory: CategoryItemModel, dateOfEntry = getTodayStr(DateFormat.StoreDate), birthYear = ''): MembershipModel {
  const membership = new MembershipModel('dummy');
  membership.tenants = person.tenants;

  membership.memberKey = person.okey ?? die('membership.util.newMembershipForPerson: person.okey is undefined');
  membership.memberName1 = person.firstName;
  membership.memberName2 = person.lastName;
  membership.memberModelType = 'person';
  membership.memberType = person.gender;
  // person.dateOfBirth was stripped (spec 1.19 Phase 4) — callers pass the birth
  // year from the vault/an existing membership when they have it.
  membership.memberBirthYear = birthYear;
  membership.memberIsDeceased = person.isDeceased ?? false;
  membership.memberDeathYear = person.deathYear ?? '';
  membership.memberZipCode = person.favZipCode;
  membership.memberBexioId = person.bexioId;
  membership.memberNickName = person.nickname ?? '';

  membership.orgKey = orgKey;
  membership.orgName = orgName;

  membership.dateOfEntry = dateOfEntry;
  membership.dateOfExit = END_FUTURE_DATE_STR;
  membership.category = membershipCategory.name;

  membership.order = 1;
  membership.relLog = getRelLogEntry(membership.dateOfEntry, membershipCategory.abbreviation ?? '');
  membership.relIsLast = true;

  // membership.price may be undefined

  return membership;
}

export function newMembershipForOrg(org: OrgModel, orgKey: string, orgName: string, membershipCategory: CategoryItemModel, dateOfEntry = getTodayStr(DateFormat.StoreDate)): MembershipModel {
  const membership = new MembershipModel('dummy');
  membership.tenants = org.tenants;

  membership.memberKey = org.okey ?? die('membership.util.newMembershipForOrg: org.okey is undefined');
  membership.memberName1 = DEFAULT_NAME;
  membership.memberName2 = org.name;
  membership.memberModelType = 'org';
  membership.memberType = org.type;
  membership.memberIsDeceased = (org.dateOfLiquidation ?? '').length > 0;
  membership.memberDeathYear = getStoreDateYear(org.dateOfLiquidation);
  membership.memberZipCode = org.favZipCode;
  membership.memberBexioId = org.bexioId;

  membership.orgKey = orgKey;
  membership.orgName = orgName;

  membership.dateOfEntry = dateOfEntry;
  membership.dateOfExit = END_FUTURE_DATE_STR;
  membership.category = membershipCategory.name;

  membership.order = 1;
  membership.relLog = getRelLogEntry(membership.dateOfEntry, membershipCategory.abbreviation ?? '');
  membership.relIsLast = true;

  // membership.price may be undefined

  return membership;
}

export function convertMembershipToCategoryChangeForm(membership: MembershipModel): CategoryChangeFormModel {
  return {
    okey: membership.okey ?? DEFAULT_KEY, // readonly
    memberName: membership.memberName1 + ' ' + membership.memberName2, // readonly
    orgName: membership.orgName ?? DEFAULT_NAME, // readonly
    dateOfChange: getTodayStr(DateFormat.StoreDate),
    membershipCategoryOld: membership.category ?? DEFAULT_MCAT, // readonly
    membershipCategoryNew: membership.category ?? DEFAULT_MCAT,
  };
}

export function convertMemberAndOrgToMembership(
  member: PersonModel | OrgModel | GroupModel,
  memberModelType: 'person' | 'org' | 'group',
  org: OrgModel | GroupModel,
  orgModelType: 'org' | 'group',
  tenantId: string, 
): MembershipModel {
  let membership = new MembershipModel(tenantId);
  switch (memberModelType) {
    case PersonModelName:
      membership = addPersonInfoToMembership(membership, member as PersonModel);
      break;
    case OrgModelName:
      membership = addOrgInfoToMembership(membership, member as OrgModel);
      break;
    case GroupModelName:
      membership = addGroupInfoToMembership(membership, member as GroupModel);
      break;
  }
  membership.orgKey = org.okey;
  membership.orgName = org.name;
  membership.orgModelType = orgModelType;
  membership.dateOfEntry = getTodayStr();
  membership.dateOfExit = END_FUTURE_DATE_STR;
  membership.category = DEFAULT_MCAT;
  return membership;
}

/**
 * The item of an org's member-category list that matches a proposed category name (spec 1.125
 * §13.1: an application proposes 'junior' | 'active' | 'candidate'). Membership categories are
 * stored by item `name`, so a proposal only counts when the list really has an item of that name;
 * otherwise undefined — a category is never invented.
 */
export function matchCategoryItem(categories: CategoryListModel | undefined, proposed: string | undefined): string | undefined {
  if (!categories || !proposed) return undefined;
  return (categories.items ?? []).some(item => item.name === proposed) ? proposed : undefined;
}

// Firestore reads return the raw doc: a field added to the model after the doc was written
// is undefined, not its class default. Every copied field is coalesced — an undefined lands
// in the membership, fails the notUndefined validation, and silently blocks the save button.
export function addPersonInfoToMembership(membership: MembershipModel, person: PersonModel): MembershipModel {
  membership.memberKey = person.okey ?? DEFAULT_KEY;
  membership.memberName1 = person.firstName ?? DEFAULT_NAME;
  membership.memberName2 = person.lastName ?? DEFAULT_NAME;
  membership.memberModelType = PersonModelName;
  membership.memberType = person.gender ?? DEFAULT_GENDER;
  // person.dateOfBirth was stripped (spec 1.19 Phase 4): memberBirthYear keeps its
  // current value (class default for a fresh membership).
  membership.memberIsDeceased = person.isDeceased ?? false;
  membership.memberDeathYear = person.deathYear ?? '';
  membership.memberZipCode = person.favZipCode ?? '';
  membership.memberBexioId = person.bexioId ?? '';
  // the person's nickname is copied in; a nickname set on the membership by hand is kept when the person has none
  if (person.nickname) membership.memberNickName = person.nickname;
  return membership;
}

export function addOrgInfoToMembership(membership: MembershipModel, org: OrgModel): MembershipModel {
  membership.memberKey = org.okey ?? DEFAULT_KEY;
  membership.memberName1 = DEFAULT_NAME;
  membership.memberName2 = org.name ?? DEFAULT_NAME;
  membership.memberModelType = OrgModelName;
  membership.memberType = org.type ?? DEFAULT_ORG_TYPE;
  membership.memberIsDeceased = (org.dateOfLiquidation ?? '').length > 0;
  membership.memberDeathYear = getStoreDateYear(org.dateOfLiquidation);
  membership.memberZipCode = org.favZipCode ?? '';
  membership.memberBexioId = org.bexioId ?? '';
  return membership;
}

export function addGroupInfoToMembership(membership: MembershipModel, group: GroupModel): MembershipModel {
  membership.memberKey = group.okey ?? DEFAULT_KEY;
  membership.memberName1 = DEFAULT_NAME;
  membership.memberName2 = group.name ?? DEFAULT_NAME;
  membership.memberModelType = GroupModelName;
  return membership;
}

/**
 * Generate a relLog entry for a membership change.
 * @param date the relevant date to write to the relLog. This is usually the date of entry or date of exit, but can be any relevant date for the change (e.g. category change date).
 * @param category the membership category abbreviation for the current membership
 * @param priorRelLog the relLog entry of the previous membership (optional, only needed if there was a previous membership and you want to keep the history of all changes in the relLog)
 * @returns
 */
export function getRelLogEntry(date: string, category: string, priorRelLog?: string): string {
  const newRelLogEntry = `${date}:${category}`;
  return priorRelLog ? `${priorRelLog},${newRelLogEntry}` : newRelLogEntry;
}

/**
 * Generate a comment for a membership change. e.g. J -> A
 * @param oldMembershipType the old membership type
 * @param newMembershipType the new membership type
 * @returns a short description of the membership change
 */
export function getMembershipCategoryChangeComment(oldMembershipCategory?: string, newMembershipCategory?: string): string {
  const oldMembershipCat = oldMembershipCategory || 'undefined';
  const newMembershipCat = newMembershipCategory || 'undefined';
  return `${oldMembershipCat} -> ${newMembershipCat}`;
}

/*-------------------------- search index --------------------------------*/
/**
 * Create an index entry for a given membership based on its values.
 * @param membership the membership for which to create the index
 * @returns the index string
 */
export function getMembershipIndex(membership: MembershipModel): string {
  let index = '';
  index = addIndexElement(index, 'mn', membership.memberName1 + ' ' + membership.memberName2);
  index = addIndexElement(index, 'mk', membership.memberKey);
  index = addIndexElement(index, 'ok', membership.orgKey);
  index = addIndexElement(index, 'on', membership.orgName);
  if (membership?.memberNickName) {
    index = addIndexElement(index, 'nn', membership.memberNickName);
  }
  return index;
}

/**
 * Returns a string explaining the structure of the index.
 * This can be used in info boxes on the GUI.
 */
export function getMembershipIndexInfo(): string {
  return 'mn:memberName mk:memberKey ok:orgKey on:orgName [nn:nickName]';
}


  // ---------------------- SRV List -------------------------------
  /**
   * Contact data of one member, resolved by the caller instead of read from the
   * replicated person fields (privacy 1.19 Phase 4): email/phone come from the
   * address-directory projection, the full dateOfBirth (StoreDate) from the vault
   * via the getAddressView callable (memberAdmin tier); '' when unavailable.
   */
  export interface MemberContact {
    email: string;
    phone: string;
    dateOfBirth: string;
  }

  /**
   * For each active SCS member, there should be an active SRV member.
   * If not, we export the SCS member data only with a comment that this is a new member.
   * If there is a current SRV member, but no corresponding SCS member, we add a comment that this member exited in the previous year.
   * @param person  The person that has the following memberships:
   * @param contact the person's resolved contact data (directory email/phone + vault dob)
   * @param currentScs  an optional currently valid SCS membership
   * @param lastYearExit an optional exit of SCS membership in the last year
   * @param currentSrv an optional currently valid SRV membership
   * @returns
   */
  export function convertToSrvDataRow(person: PersonModel, contact: MemberContact, currentScs?: MembershipModel, lastYearExit?: MembershipModel, currentSrv?: MembershipModel, postal?: AddressModel): string[] {
    const street = postal ? `${postal.streetName} ${postal.streetNumber}`.trim() : '';
    const zipCode = postal?.zipCode ?? person.favZipCode;
    const city = postal?.city ?? '';
    if (currentScs) {
      const srvCat = getSrvMemberCategory(contact.dateOfBirth);
      if (currentSrv) { // both SCS and SRV member -> current SRV member, potential address change
        return [
          'Seeclub Stäfa',
          getMGRART_Titel(currentSrv.category, contact.dateOfBirth),
          getSrvMembershipFee(currentSrv.category, contact.dateOfBirth),
          person.lastName,
          person.firstName,
          currentSrv.memberId,
          getSafeDateInSrvFormat(contact.dateOfBirth),
          street,
          zipCode,
          city,
          contact.phone,
          contact.email,
          currentSrv.orgFunction,
          checkForChanges(currentScs, currentSrv, srvCat)
        ];
      } else {  // new SRV member
        return [
          'Seeclub Stäfa',
          getMGRART_Titel('', contact.dateOfBirth),
          getSrvMembershipFee('', contact.dateOfBirth),
          person.lastName,
          person.firstName,
          '',
          getSafeDateInSrvFormat(contact.dateOfBirth),
          street,
          zipCode,
          city,
          contact.phone,
          contact.email,
          `Eintritt per 1.1.${getTodayStr(DateFormat.Year)}: neu erfassen`
        ];
      }
    } else {  // no current SCS member
      if (currentSrv) { // exited SCS member -> exited SRV member
        const comment =
          lastYearExit ? `Austritt per ${getSafeDateInSrvFormat(lastYearExit.dateOfExit)}: löschen` :
          '*** DATENFEHLER ? *** Kein SCS Mitglied, aber SRV Mitglied (prüfe die Daten in der App, wahrscheinlich ist die SRV MItgliedschaft nicht nachgeführt)';
        return [
          'Seeclub Stäfa',
          getMGRART_Titel(currentSrv.category, contact.dateOfBirth),
          getSrvMembershipFee(currentSrv.category, contact.dateOfBirth),
          person.lastName,
          person.firstName,
          currentSrv.memberId,
          getSafeDateInSrvFormat(contact.dateOfBirth),
          street,
          zipCode,
          city,
          contact.phone,
          contact.email,
          currentSrv.orgFunction,
          comment
        ];
      } else {  // no SCS and no SRV membership -> should not happen / ignore
        console.warn(`MembershipUtil.convertToSrvDataRow: person ${person.okey} has no SCS and no SRV membership`);
        return [];
      }
    }
  }

  export function getSafeDateInSrvFormat(dateStr: string): string {
    if (!dateStr || dateStr.length !== 8) return '';
    return convertDateFormatToString(dateStr, DateFormat.StoreDate, DateFormat.SrvDate);
  }

  export function getSrvMemberCategory(birthdate: string): string {
    const currentYear = Number(getTodayStr(DateFormat.Year));
    if (!birthdate || birthdate.length !== 8) return '';
    const birthYear = Number(convertDateFormatToString(birthdate, DateFormat.StoreDate, DateFormat.Year));
    return (currentYear - birthYear > 18) ? 'A' : 'J';
  }

  // ---------------------- Raw List -------------------------------
  export function convertToRawDataRow(membership: MembershipModel): string[] {
    return [
      membership.okey,
      membership.tenants.join('|'),
      membership.isArchived.toString(),
      membership.index,
      membership.tags,
      membership.notes,
      membership.memberKey,
      membership.memberName1,
      membership.memberName2,
      membership.memberModelType as string,
      membership.memberType,
      membership.memberNickName,
      membership.memberAbbreviation,
      membership.memberBirthYear,
      membership.memberDeathYear,
      membership.memberZipCode,
      membership.memberBexioId,
      membership.memberId,
      membership.orgKey,
      membership.orgName,
      membership.orgModelType as string,
      membership.dateOfEntry,
      membership.dateOfExit,
      membership.category,
      membership.state,
      membership.orgFunction,
      membership.order.toString(),
      membership.relLog,
      membership.relIsLast.toString(),
      membership.rebate + '',
      membership.rebateReason
    ];
  }

  // ---------------------- Address List -------------------------------
  export function convertToAddressDataRow(person: PersonModel, contact: MemberContact, postal?: AddressModel): string[] {
    return [
      person.firstName,
      person.lastName,
      postal ? `${postal.streetName} ${postal.streetNumber}`.trim() : '',
      postal?.zipCode ?? person.favZipCode,
      postal?.city ?? '',
      contact.phone,
      contact.email
    ];
  }

  // ---------------------- Member List -------------------------------
  export function convertToMemberDataRow(membership: MembershipModel): string[] {
    return [
      membership.memberId,
      membership.memberName1,
      membership.memberName2,
      membership.memberBirthYear,
      membership.dateOfEntry,
      membership.category,
      membership.orgFunction
    ];
  }

  // ---------------------- Clubdesk Import list -------------------------------
    export function convertToClubdeskImportRow(membership: MembershipModel, person: PersonModel, contact: MemberContact, postal?: AddressModel): string[] {
    return [
      person.firstName,
      person.lastName,
      person.gender === 'male' ? 'männlich' : person.gender === 'female' ? 'weiblich' : '',
      person.gender === 'male' ? 'Herr' : person.gender === 'female' ? 'Frau' : '',
      postal ? `${postal.streetName} ${postal.streetNumber}`.trim() : '',
      postal?.city ?? '',
      postal?.zipCode ?? person.favZipCode,
      postal?.countryCode === 'CH' ? 'Schweiz' : (postal?.countryCode ?? ''),
      contact.email,
      contact.phone,
      convertDateFormatToString(contact.dateOfBirth, DateFormat.StoreDate, DateFormat.ViewDate, false),
      convertDateFormatToString(membership.dateOfEntry, DateFormat.StoreDate, DateFormat.ViewDate, false),
      membership.memberBexioId,
      membership.category,
      membership.state === 'passive' ? 'Passivmitglied' : 'Aktivmitglied',
      membership.orgFunction,
      membership.relLog
    ];
  }

  // Returns true if any address-relevant field differs between SCS and SRV membership
  export function checkForChanges(scsMember: MembershipModel, srvMember: MembershipModel, srvCat: string): string {
    let answer = '';
    if (scsMember.memberName1 !== srvMember.memberName1 || scsMember.memberName2 !== srvMember.memberName2) {
      answer += 'Namensänderung ';
    }
    // for address changes, we can only check the zip code. In SRV, we do not store street and city in the membership.
    if (scsMember.memberZipCode !== srvMember.memberZipCode) {
      answer += 'Adressänderung ';
    }
    // membership category change
    // srvCat is A or J, category is 'active' or 'junior'
    let cat: string | undefined;
    switch(srvMember.category) {
      case 'junior': cat = 'J'; break;
      case 'double': 
      case 'active': cat = 'A'; break;
      case 'honorary':
      case 'passive': cat = undefined; break;
    }
    if (cat && cat !== srvCat) {
      answer += 'Kategorieänderung ';
    } else {
      answer += '*** Unerlaubte Kategorie ***: ' + srvMember.category;
    }
    return answer.trim();
  }

  export function getMGRART_Titel(category: string, dob: string): string {
    const cat = getSrvMemberCategory(dob);  // 'A' or 'J'
    switch(category) {
      case '': 
      case 'junior': return cat === 'J' ? 'Junioren' : 'Aktive';
      case 'double': return 'Double';
      case 'active': return 'Aktive';
      case 'honorary': return 'Aktive';
      case 'passive': return 'Passive';
    }
    return 'ERROR: Unknown Category';
  }

  export function getSrvMembershipFee(category: string, dob: string): string {
    if (category === 'double') return '0';
    return getSrvMemberCategory(dob) === 'J' ? '0' : '75';
  }

  export interface McatChange {
    memberKey: string;
    memberName1: string;
    memberName2: string;
    dateOfChange: string;
    oldCategory: string;
    newCategory: string;
  };

  export function getMembershipCategoryChanges(
  memberships: MembershipModel[],
  orgId: string,
  year: number
): McatChange[] {
  // Group memberships by memberKey
  const byMember = new Map<string, MembershipModel[]>();
  for (const m of memberships) {
    if (m.orgKey === orgId) {
      if (!byMember.has(m.memberKey)) byMember.set(m.memberKey, []);
      byMember.get(m.memberKey)!.push(m);
    }
  }
  const changes: McatChange[] = [];
  for (const [memberKey, memberMemberships] of byMember.entries()) {
    // Sort by order ascending
    const sorted = [...memberMemberships].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    for (let i = 0; i < sorted.length - 1; ++i) {
      const oldM = sorted[i];
      const newM = sorted[i + 1];
      // relIsLast=false and order+1
      if (
        oldM.relIsLast === false &&
        newM.order === (oldM.order ?? 0) + 1 &&
        oldM.memberKey === newM.memberKey &&
        oldM.orgKey === newM.orgKey &&
        oldM.dateOfExit &&
        oldM.dateOfExit.startsWith(year.toString())
      ) {
        changes.push({
          memberKey: oldM.memberKey,
          memberName1: oldM.memberName1,
          memberName2: oldM.memberName2,
          dateOfChange: oldM.dateOfExit,
          oldCategory: oldM.category,
          newCategory: newM.category
        });
      }
    }
  }
  return changes;
}

// new member
/** `genders`: the tenant's list; the new member starts with `female` if offered, else the first item. */
export function createNewMemberFormModel(org?: OrgModel, genders?: CategoryListModel): MemberNewFormModel {
  const model = { ...MEMBER_NEW_FORM_SHAPE };
  model.gender = defaultItemName(genders, model.gender);
  console.log('createNewMemberFormModel, org:', org);
  console.log('createNewMemberFormModel, model before setting org:', model);
  model.orgKey = org?.okey ?? DEFAULT_KEY;
  model.orgName = org?.name ?? DEFAULT_NAME;
  model.category = 'active';
  console.log('createNewMemberFormModel, model after setting org:', model);
  return model;
} 

export function convertFormToNewPerson(vm: MemberNewFormModel, tenantId: string): PersonModel {
  // ssn/dob/dod ride along as extra form-model fields only — PersonService strips them
  // from the person write and syncs them into the addresses vault (spec 1.19 Phase 4).
  const person = new PersonModel(tenantId) as PersonModel & { ssnId?: string; dateOfBirth?: string; dateOfDeath?: string };
  person.okey = DEFAULT_KEY;
  person.firstName = vm.firstName ?? DEFAULT_NAME;
  person.lastName = vm.lastName ?? DEFAULT_NAME;
  person.gender = vm.gender ?? DEFAULT_GENDER;
  person.dateOfBirth = vm.dateOfBirth ?? DEFAULT_DATE;
  person.dateOfDeath = vm.dateOfDeath ?? DEFAULT_DATE;
  person.ssnId = formatAhv(vm.ssnId ?? DEFAULT_ID, AhvFormat.Electronic);
  person.bexioId = vm.bexioId ?? DEFAULT_ID;

  person.notes = vm.notes ?? DEFAULT_NOTES;
  person.tags = vm.tags ?? DEFAULT_TAGS;

  return person;
}

export function convertNewMemberFormToEmailAddress(vm: MemberNewFormModel, tenantId: string): AddressModel {
  return createFavoriteEmailAddress(DEFAULT_ADDRESS_USAGE, vm.email ?? DEFAULT_EMAIL, tenantId);
}

export function convertNewMemberFormToPhoneAddress(vm: MemberNewFormModel, tenantId: string): AddressModel {
  return createFavoritePhoneAddress(DEFAULT_ADDRESS_USAGE, vm.phone ?? DEFAULT_PHONE, tenantId);
}

export function convertNewMemberFormToWebAddress(vm: MemberNewFormModel, tenantId: string): AddressModel {
  return createFavoriteWebAddress(DEFAULT_ADDRESS_USAGE, vm.web ?? DEFAULT_URL, tenantId);
}

export function convertNewMemberFormToPostalAddress(vm: MemberNewFormModel, tenantId: string): AddressModel {
  return createFavoritePostalAddress(
    DEFAULT_ADDRESS_USAGE, 
    vm.streetName ?? DEFAULT_STREETNAME,
    vm.streetNumber ?? DEFAULT_STREETNUMBER, 
    vm.zipCode ?? DEFAULT_ZIP, 
    vm.city ?? DEFAULT_CITY, 
    vm.countryCode ?? DEFAULT_COUNTRY, 
    tenantId,
  );
}

export function convertNewMemberFormToMembership(vm: MemberNewFormModel, personKey: string, tenantId: string, mcatAbbreviation: string): MembershipModel {
  const member = new MembershipModel(tenantId);
  member.memberKey = personKey;
  member.memberName1 = vm.firstName ?? DEFAULT_NAME;
  member.memberName2 = vm.lastName ?? DEFAULT_NAME;
  member.memberModelType = 'person';
  member.memberType = vm.gender ?? DEFAULT_GENDER;
  member.memberBirthYear = getBirthYear(vm.dateOfBirth ?? DEFAULT_DATE);
  member.memberIsDeceased = (vm.dateOfDeath ?? '').length > 0;
  member.memberDeathYear = getStoreDateYear(vm.dateOfDeath);
  member.memberZipCode = vm.zipCode ?? DEFAULT_ZIP;
  member.memberBexioId = vm.bexioId ?? DEFAULT_ID;
  member.orgKey = vm.orgKey ?? die('membership.util.convertFormToNewMembership: orgKey is mandatory');
  member.orgName = vm.orgName ?? DEFAULT_NAME;
  member.dateOfEntry = vm.dateOfEntry ?? getTodayStr();
  member.dateOfExit = END_FUTURE_DATE_STR;
  member.category = vm.category ?? 'active';
  member.state = 'active';
  member.order = 1;
  member.relLog = member.dateOfEntry + ':' + mcatAbbreviation;
  member.relIsLast = true;
  member.index = 'mn:' + member.memberName1 + ' ' + member.memberName2 + ', mk:' + member.memberKey + ', ok:' + member.orgKey;
  return member;
}


/**
 * From within a set of given memberships, this returns all groups that the given member belongs to. 
 * A member can belong to multiple groups within the same organization, but this method only returns unique groups.
 * @param memberships the given memberships to choose from
 * @param memberKey The member's key (person or org).
 * @returns Observable<GroupModel[]> of unique groups.
 */
export function getGroupsOfMember(memberships: MembershipModel[], memberKey?: string): GroupModel[] {
  if (!memberKey) return [];
  const ms = memberships.filter((m: MembershipModel) => m.memberKey === memberKey && m.orgModelType === 'group');
  const groups: GroupModel[] = [];
  const seen = new Set<string>();
  for (const m of ms) {
    if (!seen.has(m.okey)) {
      seen.add(m.okey);
      groups.push();
    }
  }
  return groups;
}


/*-------------------------- manual order of group members --------------------------------*/

/**
 * The members of a group in their manual order (MembershipModel.sortOrder, ascending). Members without a
 * sortOrder (legacy docs, members added after the last drag) follow the sorted ones in the order they
 * came in (by memberName2, as the lists load) — the sort is stable. Returns a new array.
 * The website resolver (`resolveGroupPeople`, @okr/cms-website-render) mirrors this rule.
 */
export function sortMembersBySortOrder<T extends { sortOrder?: number }>(members: readonly T[]): T[] {
  const rank = (m: T) => (typeof m.sortOrder === 'number' && Number.isFinite(m.sortOrder) ? m.sortOrder : Number.POSITIVE_INFINITY);
  return [...members].sort((a, b) => {
    const ra = rank(a), rb = rank(b);
    if (ra === rb) return 0;
    return ra < rb ? -1 : 1;
  });
}

/**
 * The sortOrder writes after a member list was reordered: every member gets its 1-based position;
 * only the members whose stored sortOrder differs are returned.
 */
export function getSortOrderChanges<T extends { okey: string; sortOrder?: number }>(ordered: readonly T[]): { okey: string; sortOrder: number }[] {
  return ordered
    .map((m, i) => ({ okey: m.okey, sortOrder: i + 1, current: m.sortOrder }))
    .filter((c) => c.current !== c.sortOrder)
    .map(({ okey, sortOrder }) => ({ okey, sortOrder }));
}

/**
 * True from the exit date on (`today` is a StoreDate). A membership that is followed by another one (category change)
 * still counts on its exit day: the next one starts the day after, and the member would be missing on that day.
 */
export function hasMembershipEnded(membership: Pick<MembershipModel, 'dateOfExit' | 'relIsLast'>, today = getTodayStr()): boolean {
  if (membership.relIsLast === false && membership.dateOfExit === today) return false;
  return !isAfterDate(membership.dateOfExit, today);
}

/** True from the entry date on (`today` is a StoreDate). A membership without an entry date has started. */
export function hasMembershipStarted(membership: Pick<MembershipModel, 'dateOfEntry'>, today = getTodayStr()): boolean {
  return !membership.dateOfEntry || !isAfterDate(membership.dateOfEntry, today);
}
