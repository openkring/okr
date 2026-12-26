import { inject, Injectable } from '@angular/core';
import { map, Observable, of } from 'rxjs';
import { getFunctions, httpsCallable } from 'firebase/functions';

import { ENV, activeFirebaseApp } from '@okr/shared-config';
import { END_FUTURE_DATE_STR } from '@okr/shared-constants';
import { FirestoreService } from '@okr/shared-data-access';
import { I18nService } from '@okr/shared-i18n';
import { AvatarInfo, CategoryListModel, DbQuery, MembershipCollection, MembershipModel, UserModel } from '@okr/shared-models';
import { error } from '@okr/shared-util-angular';
import { addDuration, addSystemQueries, DateFormat, getAvatarInfo, getCategoryAttribute, getFullName, getSystemQuery, getTodayStr, isAfterDate } from '@okr/shared-util-core';

import { createComment } from '@okr/comment-util';

import { CategoryChangeFormModel, SettleResult, SettlementChoice, getMembershipCategoryChangeComment, getMembershipIndex, getRelLogEntry } from '@okr/relationship-membership-util';
import { ActivityService } from '@okr/activity-data-access';

const PFX = '@relationship/membership/data-access.';

@Injectable({
  providedIn: 'root'
})
export class MembershipService {
  private readonly env = inject(ENV);
  private readonly firestoreService = inject(FirestoreService);
  private readonly activityService = inject(ActivityService);
  private readonly i18nService = inject(I18nService);
  private readonly i18n = this.i18nService.translateAll({
    create_conf:  PFX + 'create.conf',
    create_error: PFX + 'create.error',
    update_conf:  PFX + 'update.conf',
    update_error: PFX + 'update.error',
    delete_conf:  PFX + 'delete.conf',
    delete_error: PFX + 'delete.error',
    end_conf:     PFX + 'end.conf',
    end_error:    PFX + 'end.error',
  });

  private readonly settleExitFn = httpsCallable<{ taskKey: string; choice: SettlementChoice | 'preview' }, SettleResult>(
    getFunctions(activeFirebaseApp(), 'europe-west6'),
    'settleMembershipExit'
  );

  /**
   * Exit fee settlement (spec 1.105): 'preview' returns the figures of the settlement task, a choice
   * runs it. Refusals arrive as HttpsError 'failed-precondition' with `details.reason`; the caller
   * shows them, nothing is swallowed here.
   */
  public async settleExit(taskKey: string, choice: SettlementChoice | 'preview'): Promise<SettleResult> {
    return (await this.settleExitFn({ taskKey, choice })).data;
  }

  /*-------------------------- CRUD operations --------------------------------*/
  /**
 * Create a new membership and save it to the database.
 * @param membership the new membership to save
 * @param currentUser the UserModel of the currently logged in user, used for logging and confirmation messages.
 * @returns the document id of the stored membership in the database or undefined if the operation failed
 */
  public async create(membership: MembershipModel, currentUser?: UserModel): Promise<string | undefined> {
    membership.index = getMembershipIndex(membership);
    const key = await this.firestoreService.createModel<MembershipModel>(MembershipCollection, membership, this.i18n.create_conf(), this.i18n.create_error(), currentUser);
    const payload = `${key}: ${getFullName(membership.memberName1, membership.memberName2)} in ${membership.orgName}`;
    if (key) void this.activityService.log('membership', 'create', currentUser, payload);
    return key;
  }

  /**
   * Retrieve an existing membership from the database.
   * @param key the key of the membership to retrieve
   * @returns the membership as an Observable or undefined if not found
   */
  public read(key: string): Observable<MembershipModel | undefined> {
    return this.firestoreService.readTenantModel<MembershipModel>(MembershipCollection, key, this.env.tenantId);
  }

  public async update(membership: MembershipModel, currentUser?: UserModel): Promise<string | undefined> {
    membership.index = getMembershipIndex(membership);
    const key = await this.firestoreService.updateModel<MembershipModel>(MembershipCollection, membership, false, this.i18n.update_conf(), this.i18n.update_error(), currentUser);
    const payload = `${key}: ${getFullName(membership.memberName1, membership.memberName2)} in ${membership.orgName}`;
    if (key) void this.activityService.log('membership', 'update', currentUser, payload);
    return key;
  }

  public async delete(membership: MembershipModel, currentUser?: UserModel): Promise<string | undefined> {
    const payload = `${membership.okey}: ${getFullName(membership.memberName1, membership.memberName2)} in ${membership.orgName}`;
    const key = await this.firestoreService.deleteModel<MembershipModel>(MembershipCollection, membership, this.i18n.delete_conf(), this.i18n.delete_error(), currentUser);
    if (key) void this.activityService.log('membership', 'delete', currentUser, payload);
    return key;
  }

  /**
   * End an existing membership by setting its validTo date.
   * @param membership the membership to end
   * @param dateOfExit the end date of the membership
   * @param currentUser the UserModel of the currently logged in user, used for logging and confirmation messages.
   * @returns the document id of the updated membership in the database or undefined if the operation failed
   */
  public async endMembershipByDate(membership: MembershipModel, dateOfExit: string, currentUser?: UserModel): Promise<string | undefined> {
    if (membership.dateOfExit.startsWith('9999') && dateOfExit && dateOfExit.length === 8) {
      membership.dateOfExit = dateOfExit;
      membership.relIsLast = true;
      membership.relLog = getRelLogEntry(dateOfExit, 'X', membership.relLog);
      return await this.firestoreService.updateModel<MembershipModel>(MembershipCollection, membership, false, this.i18n.end_conf(), this.i18n.end_error(), currentUser);
    }
    return undefined;
  }

  /**
   * Conclude a membership category change by ending the existing membership and creating a new one with the new category.
   * The existing membership is ended one day before the given newValidFrom.
   * The new membership starts on the given newValidFrom.
   * @param oldMembership the existing membership that will be ended
   * @param membershipChange the view model from the modal with the new membership category and the date of the category change
   * @param membershipCategory the list of membership categories to use for the new membership
   * @param currentUser the UserModel of the currently logged in user, used for logging and confirmation messages.
   * @return the document id of the newly created membership in the database or undefined if the operation failed
   */
  public async saveMembershipCategoryChange(
    oldMembership: MembershipModel,
    membershipChange: CategoryChangeFormModel,
    membershipCategory: CategoryListModel,
    currentUser?: UserModel): Promise<string | undefined> {
    if (!currentUser) {
      return error(undefined, 'FirestoreService.saveMembershipCategoryChange: currentUser is mandatory.', true);
    }
    oldMembership.relIsLast = false;
    oldMembership.dateOfExit = addDuration(membershipChange.dateOfChange ?? getTodayStr(), { days: -1 });
    await this.update(oldMembership, currentUser);

    // add a comment about the category change to the current membership
    const message = getMembershipCategoryChangeComment(oldMembership.category, membershipChange.membershipCategoryNew);;
    const comment = createComment(currentUser.okey, currentUser.firstName + ' ' + currentUser.lastName, message, MembershipCollection + '.' + oldMembership.okey, this.env.tenantId);
    await this.firestoreService.saveComment(comment);

    // create a new membership with the new type and the start date
    const newMembership = this.copyMembershipWithNewType(oldMembership, membershipChange, membershipCategory);
    const key = await this.create(newMembership, currentUser);

    if (key) {
      // add a comment about the category change to the new membership
      await this.firestoreService.saveComment(comment);
      return key;
    }
    return undefined;
  }

  /**
   * Clone a membership with a new type and apply the changes needed for a category change. 
   * It is used for membership category changes, where we end the existing membership and create a new one with the new type.
   * @param oldMembership the existing membership that is cloned into a new one
   * @param membershipChange the data neede for the category change (old and new category, date of change)
   * @param membershipCategory the list of membership categories to use for the new membership
   * @returns the copied membership
   */
  public copyMembershipWithNewType(oldMembership: MembershipModel, membershipChange: CategoryChangeFormModel, membershipCategory: CategoryListModel): MembershipModel {
    const newMembership = structuredClone(oldMembership);
    newMembership.okey = '';  // the new membership gets a new key (generated in create method)
    newMembership.category = membershipChange.membershipCategoryNew ?? 'active';

    // finds the mcat category and returns its state attribute (mapping the category to its state)
    newMembership.state = getCategoryAttribute(membershipCategory, newMembership.category, 'state') as string;
    newMembership.dateOfEntry = membershipChange.dateOfChange ?? getTodayStr();
    newMembership.dateOfExit = END_FUTURE_DATE_STR;
    newMembership.order = (oldMembership.order ?? 0) + 1;
    newMembership.relIsLast = true;
    const cat = getCategoryAttribute(membershipCategory, newMembership.category, 'abbreviation') + '';
    newMembership.relLog = getRelLogEntry(newMembership.dateOfEntry, cat, oldMembership.relLog);
    return newMembership;
  }

  /*-------------------------- LIST / QUERY  --------------------------------*/
  public list(orderBy = 'memberName2', sortOrder = 'asc'): Observable<MembershipModel[]> {
    return this.firestoreService.searchData<MembershipModel>(MembershipCollection, getSystemQuery(this.env.tenantId), orderBy, sortOrder);
  }

  /**
   * List the memberships of a given subject (person or organization).
   * @param memberKey the given subject to list its memberships for.
   * @param modelType The member model type ('person' or 'org'), optional
   * @param orgModelType the model type of the org ('org' org 'group'), optional
   * @returns a list of the subject's memberships as an Observable
   */
  public listMembershipsOfMember(memberKey?: string, modelType?: string, orgModelType?: string): Observable<MembershipModel[]> {
    if (!memberKey || memberKey.length === 0) return of([] as MembershipModel[]);
    if (modelType && (modelType !== 'person' && modelType !== 'org')) return of([] as MembershipModel[]);
    if (orgModelType && (orgModelType !== 'org' && orgModelType !== 'group')) return of([] as MembershipModel[]);
    // Neither type given matched nothing before (the old client-side filter fell through to an
    // empty array); keep that contract rather than widening it by accident.
    if (!modelType && !orgModelType) return of([] as MembershipModel[]);

    // Server-side query instead of streaming the whole collection and filtering in the client.
    // The old implementation was `this.list().pipe(filter)`, so asking for ONE person's
    // memberships pulled every membership of the tenant — 1,497 documents on scs, to find a
    // handful (spec 1.53 follow-up).
    //
    // `orderBy 'orgKey'` is not cosmetic: it makes the query match a composite index whose
    // equality prefix is exactly what is filtered here. There are two, one per call shape:
    //   tenants + isArchived + memberKey + memberModelType + orgKey                 (no orgModelType)
    //   tenants + isArchived + memberKey + memberModelType + orgModelType + orgKey  (with it)
    // Changing the order or the clauses may require a new index — check
    // `firebase firestore:indexes` against firestore.indexes.json first, the file drifts.
    const dbQuery: DbQuery[] = [{ key: 'memberKey', operator: '==', value: memberKey }];
    if (modelType) dbQuery.push({ key: 'memberModelType', operator: '==', value: modelType });
    if (orgModelType) dbQuery.push({ key: 'orgModelType', operator: '==', value: orgModelType });
    return this.firestoreService.searchData<MembershipModel>(
      MembershipCollection, addSystemQueries(dbQuery, this.env.tenantId), 'orgKey', 'asc');
  }

  /**
   * Returns a list of unique org|group keys for the given member.
   * @param memberKey The member's key (person or org).
   * @param modelType The member model type ('person' or 'org').
   * @returns Observable<string[]> of unique org|group keys.
   */
  public listOrgsOfMember(memberKey: string, modelType: string): Observable<string[]> {
    return this.listMembershipsOfMember(memberKey, modelType).pipe(
      map(memberships => {
        const seen = new Set<string>();
        const orgKeys: string[] = [];
        for (const m of memberships) {
          const key = `${m.orgModelType}.${m.orgKey}`;
          if (!seen.has(key)) {
            seen.add(key);
            orgKeys.push(key);
          }
        }
        return orgKeys;
      })
    );
  }

  /**
   * Returns true if there is a current membership of member in org.
   * @param member a person, group or org
   * @param org  a group or org
   * @returns 
   */
  public async isMemberOf(member: AvatarInfo, org: AvatarInfo): Promise<boolean> {
    if (!member?.key || !org?.key) return false;
    const query = getSystemQuery(this.env.tenantId);
    query.push({ key: 'memberModelType', operator: '==', value: member.modelType });
    query.push({ key: 'memberKey', operator: '==', value: member.key });
    query.push({ key: 'orgModelType', operator: '==', value: org.modelType });
    query.push({ key: 'orgKey', operator: '==', value: org.key });
    query.push({ key: 'relIsLast', operator: '==', value: true });
    const memberships = await this.firestoreService.getDataOnce<MembershipModel>(MembershipCollection, query, 'memberName2', 'asc');
    const result = memberships.filter(m => isAfterDate(m.dateOfExit, getTodayStr(DateFormat.StoreDate))) ?? [];
    return result.length > 0;
  }

  /**
 * List the members of a given organization or group.
 *
 * `orgModelType` is REQUIRED, because orgs and groups share one key namespace by design:
 * an org may have an implicit same-key group carrying its chat/calendar/content (org `scs`
 * "Seeclub Stäfa" + group `scs` "Ganzer Verein"), so `orgKey == 'scs'` alone matches the
 * memberships of both and would count a person once per side. The discriminator was
 * optional until 2026-08; every caller passes it now, so the ambiguous bare-key match is
 * gone rather than merely documented.
 * @param orgKey the given organization or group to list its members for.
 * @param orgModelType filter to memberships whose object is an 'org' or a 'group'.
 * @returns a list of the memberships as an Observable
 */
  public listMembersOfOrg(orgKey: string, orgModelType: 'org' | 'group'): Observable<MembershipModel[]> {
    if (!orgKey || orgKey.length === 0) return of([]);
    return this.list().pipe(
      map((memberships: MembershipModel[]) => {
        return memberships.filter((membership: MembershipModel) =>
          membership.orgKey === orgKey && membership.orgModelType === orgModelType);
      }));
  }

  public getMemberAvatar(membership: MembershipModel): AvatarInfo | undefined {
    return getAvatarInfo(membership, 'membership');
  }

  // tbd: we probably need to check for duplicates here
  public getMemberAvatars(memberships: MembershipModel[]): AvatarInfo[] {
    const avatars: AvatarInfo[] = [];
    for (const m of memberships) {
      const avatar = this.getMemberAvatar(m);
      if (avatar) {
      avatars.push(avatar);
      }
    }
    return avatars;
  }

  /*-------------------------- exports --------------------------------*/
  public async export(): Promise<void> {
    console.log('MembershipService.export: export are not implemented yet.');
  }

  /*   const index = await this.selectExportType();
    if (index === undefined) return;
    if (index === 0) {
      await this.exportAddressesFromJoinedList('');
      // tbd: check whether it really is a joined list. Currently, it is only callable from ScsContactsList
      //await exportCsv(this.filteredItems(), 'all', 'all');
    }
    if (index === 1) await this.exportSrvList('srv');
    if (index === 2) await this.exportAddressList('address');
  } */

  /*   private async selectExportType(): Promise<number | undefined> {
      const modal = await this.modalController.create({
        component: OkrLabelSelectModal,
        componentProps: {
          labels: [
            '@membership.select.default', 
            '@membership.select.srv', 
            '@membership.select.address'
          ],
          icons: ['list-circle', 'menu', 'list'],
          title: '@membership.select.title'
        }
      });
      modal.present();
      const { data, role } = await modal.onDidDismiss();
      if (role === 'confirm') {
        if (data !== undefined) {
          return parseInt(data);
        }
      }
      return undefined;
    } */

  /*  // we start with SCS members list. For each SCS member, we read its SRV member and subject, and merge to the needed information.
   public async exportSrvList(tableName: string): Promise<void> {
     const table: string[][] = [];
     table.push(getSrvHeaderRow());
     for (const member of this.filteredItems()) {
       this.addSrvRowToTable(table, member);
     }
     // add all Austritte from last year with SRV info to this list
     const exits = await firstValueFrom(this.getAllExitsFromLastYear());
     for (const exit of exits) {
       this.addExitedMembershipsToTable(table, exit);
     }
     exportCsv(table, getExportFileName('scsSrv', EXPORT_FORMATS[ExportFormat.XLSX].abbreviation), tableName, { feature: 'membership', pii: true });
   } */

  /*   private async addSrvRowToTable(table: string[][], member: BaseModel): Promise<void> {
      if (isMembership(member)) {
        const row = await (member.objectKey === OrgKey.SCS ? this.getSrvRowFromScsMember(member) : this.getSrvRowFromSrvMember(member));
        if (row) table.push(row);       
      }
    } */

  /*   private async addExitedMembershipsToTable(table: string[][], member: BaseModel): Promise<void> {
      if (isMembership(member)) {
        const mcat = await this.getMembershipByDate(member.subjectKey);
        if (mcat) {
          console.log(`${member.subjectName2} ${member.subjectName} is still member of SCS with category ${getCategoryAbbreviation(ScsMemberTypes, mcat)} and validTo ${member.validTo}`);
        } else {  // exited
          const row = await this.getSrvRowFromScsMember(member);
          if (row) table.push(row);         
        }
      }
    } */

  /*   private getAllExitsFromLastYear(): Observable<BaseModel[]> {
      return this.dataService.searchData(CollectionNames.Membership, [
        { key: 'objectKey', operator: '==', value: OrgKey.SCS },
        { key: 'state', operator: '==', value: MembershipState.Active },
        { key: 'validTo', operator: '>=', value: getStartOfYear(-1)+'' },
        { key: 'validTo', operator: '<=', value: getEndOfYear(-1)+'' }
      ], 'validTo', 'desc');
    } */

  /*   private async getSrvRowFromScsMember(scsMember: RelationshipModel): Promise<string[] | undefined> {
      const srvMember$ = this.dataService.searchData(CollectionNames.Membership, [
        { key: 'objectKey', operator: '==', value: OrgKey.SRV },
        { key: 'subjectKey', operator: '==', value: scsMember.subjectKey },
      ], 'validFrom', 'desc');     // the sorting is to select the last membership
      
      //this.dataService.readModel(CollectionNames.Membership, scsMember.okey);
      const person$ = this.dataService.readModel(CollectionNames.Subject, scsMember.subjectKey);
      return await firstValueFrom(combineLatest([srvMember$, person$]).pipe(map(([srvMembers, person]) => {
        if (srvMembers.length > 0) {
          return (isMembership(srvMembers[0]) && isSubject(person)) ? convertToSrvDataRow(person, scsMember, srvMembers[0]) : undefined;
        } else {
          return (isSubject(person)) ? convertToSrvDataRow(person, scsMember, undefined) : undefined;
        }
      }))); 
    }
   */
  /*   private async getSrvRowFromSrvMember(srvMember: RelationshipModel): Promise<string[] | undefined> {
      const scsMember$ = this.dataService.searchData(CollectionNames.Membership, [
        { key: 'objectKey', operator: '==', value: OrgKey.SCS },
        { key: 'subjectKey', operator: '==', value: srvMember.subjectKey },
      ], 'validFrom', 'desc');   // the sorting is to select the last membership
      
      //this.dataService.readModel(CollectionNames.Membership, scsMember.okey);
      const person$ = this.dataService.readModel(CollectionNames.Subject, srvMember.subjectKey);
      return await firstValueFrom(combineLatest([scsMember$, person$]).pipe(map(([scsMembers, person]) => {
        if (isMembership(scsMembers[0]) && isSubject(person)) {
          return convertToSrvDataRow(person, scsMembers[0], srvMember);
        } else {
          return undefined;
        }
      }))); 
    } */


  /*   public async exportAddressList(tableName: string): Promise<void> {
      const table: string[][] = [];
      const fn = generateRandomString(10) + '.' + EXPORT_FORMATS[ExportFormat.XLSX].abbreviation;
      table.push(['SubjectKey', 'MembershipKey', 'Vorname', 'Name', 'Strasse', 'PLZ', 'Ort', 'Telefon', 'Email', 'Geburtsdatum', 'Eintrittsdatum', 'MKat']);
      for (const item of this.filteredItems()) {
        const member = item as RelationshipModel;
        const person = await firstValueFrom(this.dataService.readModel(CollectionNames.Subject, member.subjectKey)) as SubjectModel;
        if (person) {
          table.push([
            person.okey!,
            member.okey!,
            person.firstName,
            person.name,
            person.favStreetName,
            person.favStreetNumber,
            person.favZip,
            person.favCity,
            person.favPhone,
            person.favEmail,
            person.dateOfBirth,
            member.relLog.substring(0, 4),
            getCategoryAbbreviation(ScsMemberTypes, member.subType)
          ]);
        }
      }
      exportCsv(table, fn, tableName, { feature: 'membership', pii: true });
    } */

  /*  public async exportAddressesFromJoinedList(tableName: string): Promise<void> {
     const table: string[][] = [];
     const fn = generateRandomString(10) + '.' + EXPORT_FORMATS[ExportFormat.XLSX].abbreviation;
     table.push(['SubjectKey', 'MembershipKey', 'Vorname', 'Name', 'Strasse', 'PLZ', 'Ort', 'Telefon', 'Email', 'Geburtsdatum', 'Eintrittsdatum', 'MKat']);
     for (const item of this.filteredItems()) {
       const member = item as MembershipSubjectModel;
       table.push([
         member.subjectKey,
         member.okey!,
         member.subjectName2, 
         member.subjectName, 
         member.subjectStreet, 
         member.subjectZipCode, 
         member.subjectCity, 
         member.subjectPhone, 
         member.subjectEmail, 
         member.subjectDateOfBirth,
         member.relLog.substring(0, 4),
         getCategoryAbbreviation(ScsMemberTypes, member.subType)
       ]);
     }
     exportCsv(table, fn, tableName, { feature: 'membership', pii: true });
   } */

  /*   public async getMembershipByDate(subjectKey: string, evalDate = getTodayStr(DateFormat.StoreDate), orgKey = OrgKey.SCS): Promise<number | undefined> {
      const memberships = await firstValueFrom(this.dataService.searchData(CollectionNames.Membership, [
        { key: 'objectKey', operator: '==', value: orgKey },
        { key: 'subjectKey', operator: '==', value: subjectKey },
        { key: 'validFrom', operator: '<=', value: evalDate },
      ], 'validFrom', 'desc'));        // keep open membership (empty string) at the beginning of the list
      if (memberships.length === 0) return undefined;      // the given subjectKey does not have any memberships
      if (memberships.length > 1) {
        warn(`MembershipService.getMembershipByDate: there are ${memberships.length} memberships for ${subjectKey} on ${evalDate} (overlapping memberships should not exist).`);
        return undefined;
      }
      const membership = memberships[0] as RelationshipModel;
      if (isMembership(membership)) {
        if (membership.validTo >= evalDate) return membership.subType;   // there is a current membership (either ScsMemberType or MemberType)
      }
      return undefined;   // member exited before evalDate
    } */
}
