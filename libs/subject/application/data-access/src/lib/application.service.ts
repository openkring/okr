import { inject, Injectable } from '@angular/core';
import { Observable, firstValueFrom, map } from 'rxjs';
import { getFunctions, httpsCallable } from 'firebase/functions';

import { ENV, activeFirebaseApp } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { I18nService } from '@okr/shared-i18n';
import {
  AddressCollection, AddressModel, ApplicationCollection, ApplicationModel, ApplicationModelName, ApplicationState, AvatarInfo,
  PersonalRelModel, PersonModelName, TaskModel, UserModel
} from '@okr/shared-models';
import {
  addWorkDays, getAvatarInfo, getDeletePatch,
  getSystemQuery, getTodayStr, isActiveApplicationState, isValidAt
} from '@okr/shared-util-core';
import { showToast } from '@okr/shared-util-angular';
import { ToastController } from '@ionic/angular';
import { ActivityService } from '@okr/activity-data-access';
import { PersonalRelService } from '@okr/relationship-personal-rel-data-access';
import { ResponsibilityService } from '@okr/relationship-responsibility-data-access';
import { AddressService } from '@okr/subject-address-data-access';
import { createFavoriteAddress } from '@okr/subject-address-util';
import { PersonService } from '@okr/subject-person-data-access';
import { TaskService } from '@okr/project-task-data-access';
import { CommentService } from '@okr/comment-data-access';
import {
  getApplicationIndex, isMembershipApplication, mergeApplications, newParentPerson, toPersonModel, withCurrentState
} from '@okr/application-util';

/** all application strings live in the feature lib's scope (there is no `@application` scope) */
const PFX = '@subject/application/feature.';

/** the persons an application created: the applicant and, for youth, the parent */
export interface RecordedPersons {
  personKey: string;
  parentKey?: string;
}

/** still in progress: open, on the waiting list, invited or in the course (legacy applied/reviewing included) */
function isOpenApplication(app: ApplicationModel): boolean {
  return isActiveApplicationState(app.state);
}

/**
 * Where the application's log (comments) lives: on the application until a person is recorded for it,
 * then on that person — from then on the application is an alias of the person.
 */
export function applicationCommentParentKey(app: Pick<ApplicationModel, 'okey' | 'personKey'>): string {
  return app.personKey ? `${PersonModelName}.${app.personKey}` : `${ApplicationModelName}.${app.okey}`;
}

@Injectable({ providedIn: 'root' })
export class ApplicationService {
  private readonly env              = inject(ENV);
  private readonly firestoreService = inject(FirestoreService);
  private readonly activityService  = inject(ActivityService);
  private readonly personService    = inject(PersonService);
  private readonly addressService   = inject(AddressService);
  private readonly personalRelService     = inject(PersonalRelService);
  private readonly responsibilityService  = inject(ResponsibilityService);
  private readonly taskService      = inject(TaskService);
  private readonly commentService   = inject(CommentService);
  private readonly toastController  = inject(ToastController);
  private readonly i18nService      = inject(I18nService);

  private readonly i18n = this.i18nService.translateAll({
    create_conf:        PFX + 'create.save.conf',
    create_error:       PFX + 'create.save.error',
    update_conf:        PFX + 'update.save.conf',
    update_error:       PFX + 'update.save.error',
    delete_conf:        PFX + 'delete.conf',
    delete_error:       PFX + 'delete.error',
    admit_conf:         PFX + 'admit.conf',
    admit_error:        PFX + 'admit.error',
    abort_conf:         PFX + 'abort.conf',
    decline_conf:       PFX + 'decline.conf',
    waitlist_conf:      PFX + 'waitlist.conf',
    mail_conf:          PFX + 'send.confirmation_sent',
    mail_decision_conf: PFX + 'send.decision_sent',
    mail_failed:        PFX + 'send.error',
    mail_accepted:      PFX + 'mail.subject_accepted',
    mail_rejected:      PFX + 'mail.subject_rejected',
    person_conf:        PFX + 'person.conf',
    person_error:       PFX + 'person.error',
    link_conf:          PFX + 'person.link_conf',
    link_error:         PFX + 'person.link_error',
    merge_conf:         PFX + 'merge.conf',
    merge_error:        PFX + 'merge.error',
  });

  private readonly sendEmailFn = httpsCallable<unknown, void>(
    getFunctions(activeFirebaseApp(), 'europe-west6'),
    'sendEmail'
  );

  /*----------- CRUD ----------- */

  public list(orderBy = 'submittedAt', sortOrder: 'asc' | 'desc' = 'desc'): Observable<ApplicationModel[]> {
    return this.firestoreService.searchData<ApplicationModel>(
      ApplicationCollection,
      getSystemQuery(this.env.tenantId),
      orderBy,
      sortOrder
    ).pipe(map(apps => apps.map(withCurrentState)));   // unmigrated documents carry the legacy states
  }

  public read(key?: string): Observable<ApplicationModel | undefined> {
    return this.firestoreService.readModel<ApplicationModel>(ApplicationCollection, key)
      .pipe(map(app => app ? withCurrentState(app) : undefined));
  }

  public async create(application: ApplicationModel, currentUser?: UserModel): Promise<string | undefined> {
    application.submittedAt = new Date().toISOString();
    application.state       = 'open';
    application.index       = getApplicationIndex(application);
    const key = await this.firestoreService.createModel<ApplicationModel>(
      ApplicationCollection, application, this.i18n.create_conf(), this.i18n.create_error(), currentUser
    );
    if (!key) return undefined;
    application.okey = key;

    const taskKey = await this.createApplicationTask(application, currentUser);
    if (taskKey) {
      application.taskKey = taskKey;
      await this.firestoreService.updateModel<ApplicationModel>(
        ApplicationCollection, application, false, '', '', currentUser
      );
    }

    void this.sendConfirmationMail(application);
    void this.activityService.log('application', 'create', currentUser,
      `${key}: ${application.lastName}/${application.firstName} (${application.applicationAs}) → open`);
    return key;
  }

  public async update(application: ApplicationModel, currentUser?: UserModel): Promise<string | undefined> {
    application.index = getApplicationIndex(application);
    const key = await this.firestoreService.updateModel<ApplicationModel>(
      ApplicationCollection, application, false, this.i18n.update_conf(), this.i18n.update_error(), currentUser
    );
    if (key) void this.activityService.log('application', 'update', currentUser,
      `${application.okey}: ${application.lastName}/${application.firstName} (${application.applicationAs}) → ${application.state}`);
    return key;
  }

  public async delete(application: ApplicationModel, currentUser?: UserModel): Promise<void> {
    Object.assign(application, getDeletePatch(application.tenants, this.env.tenantId));
    const key = await this.firestoreService.updateModel<ApplicationModel>(
      ApplicationCollection, application, false, this.i18n.delete_conf(), this.i18n.delete_error(), currentUser
    );
    if (key) void this.activityService.log('application', 'delete', currentUser,
      `${application.okey}: ${application.lastName}/${application.firstName}`);
  }

  /*----------- Workflow ----------- */

  /**
   * Saves an edit from the modal. A change of state that ends the application (admitted, aborted,
   * declined) stamps `closedAt` and closes the linked task; reopening it clears `closedAt`. No mail and
   * no person: those side effects belong to the actions of the list (Aufnehmen, Beenden …).
   */
  public async saveEdited(before: ApplicationModel, after: ApplicationModel, currentUser?: UserModel): Promise<string | undefined> {
    const wasActive = isOpenApplication(before);
    const isActive  = isOpenApplication(after);
    if (wasActive && !isActive) after.closedAt = new Date().toISOString();
    if (!wasActive && isActive) after.closedAt = '';
    const key = await this.update(after, currentUser);
    if (key && wasActive && !isActive) await this.closeLinkedTask(after, currentUser);
    return key;
  }

  /** «Auf Warteliste setzen»: the applicant should do a (later) course. */
  public async setWaitlist(application: ApplicationModel, currentUser?: UserModel): Promise<void> {
    if (!isOpenApplication(application) || application.state === 'waitlist') return;
    application.state = 'waitlist';
    const key = await this.writeSilently(application, currentUser);
    if (!key) return;
    await showToast(this.toastController, this.i18n.waitlist_conf());
    void this.activityService.log('application', 'waitlist', currentUser,
      `${application.okey}: ${application.lastName}/${application.firstName} → waitlist`);
  }

  /**
   * «Aufnehmen»: the person (unless already recorded), addresses and (for youth) parents, then state
   * `admitted`, the linked task closed and the decision mail. A course registration (`applicationFor:
   * 'course'`, spec 1.125 §13.2) never creates a member — it is left untouched.
   */
  public async admit(application: ApplicationModel, currentUser?: UserModel): Promise<RecordedPersons | undefined> {
    if (!isMembershipApplication(application)) return undefined;
    if (!isOpenApplication(application)) return undefined;
    try {
      // the person exists already when «Als Person erfassen» ran (or a person was linked) before
      const hadPerson = !!application.personKey;
      const recorded: RecordedPersons = hadPerson
        ? { personKey: application.personKey }
        : await this.provisionPerson(application, currentUser);
      const { personKey } = recorded;

      application.state     = 'admitted';
      application.closedAt  = new Date().toISOString();
      application.personKey = personKey;
      if (!await this.writeSilently(application, currentUser)) throw new Error(`application write failed (person ${personKey})`);
      if (!hadPerson) await this.moveLogToPerson(application);
      await this.closeLinkedTask(application, currentUser);
      await showToast(this.toastController, this.i18n.admit_conf());

      void this.sendDecisionMail('application.accepted', application, currentUser);
      void this.activityService.log('application', 'admit', currentUser,
        `${application.okey}: ${application.lastName}/${application.firstName} (${application.applicationAs}) → admitted`);
      return recorded;
    } catch (err) {
      console.error('ApplicationService.admit:', err);
      await showToast(this.toastController, this.i18n.admit_error());
      return undefined;
    }
  }

  /** The assignee of the application's task — «Verantwortlich»; undefined without a task. */
  public async readResponsible(application: ApplicationModel): Promise<AvatarInfo | undefined> {
    if (!application.taskKey) return undefined;
    try {
      const task = await firstValueFrom(this.taskService.read(application.taskKey));
      return task?.assignee;
    } catch {
      return undefined;
    }
  }

  /**
   * Adds an entry to the application's log (a call, an e-mail): a comment on the application, or on its
   * person once one is recorded. `kind` goes to the comment's tags.
   */
  public async logContact(application: ApplicationModel, kind: 'call' | 'email', text: string, currentUser?: UserModel): Promise<void> {
    await this.commentService.create(applicationCommentParentKey(application), text, currentUser, [], kind);
  }

  /**
   * «Als Person erfassen» (spec 1.152 §9): the person part of `accept()` — person, addresses and,
   * for youth, the parent — without deciding the application. Sets `personKey`, leaves `state` open.
   * Offered for every open application without a person, course registrations included (A8).
   * Returns the recorded person (and parent), or undefined when it failed.
   */
  public async createPerson(application: ApplicationModel, currentUser?: UserModel): Promise<RecordedPersons | undefined> {
    if (application.personKey) return { personKey: application.personKey };
    if (!isOpenApplication(application)) return undefined;
    try {
      const recorded = await this.provisionPerson(application, currentUser);
      const { personKey } = recorded;
      application.personKey = personKey;
      // updateModel never throws: undefined means the application write failed (its own error toast is suppressed)
      if (!await this.writeSilently(application, currentUser)) {
        application.personKey = '';
        throw new Error(`ApplicationService.createPerson: application write failed (person ${personKey} created)`);
      }
      await this.moveLogToPerson(application);
      await showToast(this.toastController, this.i18n.person_conf());
      void this.activityService.log('application', 'create-person', currentUser,
        `${application.okey}: ${application.lastName}/${application.firstName} → person ${personKey}`);
      return recorded;
    } catch (err) {
      console.error('ApplicationService.createPerson:', err);
      await showToast(this.toastController, this.i18n.person_error());
      return undefined;
    }
  }

  /** Links an existing person instead of creating one: sets `personKey` only (spec 1.152 §9). */
  public async linkPerson(application: ApplicationModel, personKey: string, currentUser?: UserModel): Promise<void> {
    application.personKey = personKey;
    if (!await this.writeSilently(application, currentUser)) {
      application.personKey = '';
      await showToast(this.toastController, this.i18n.link_error());
      return;
    }
    await this.moveLogToPerson(application);
    await showToast(this.toastController, this.i18n.link_conf());
    void this.activityService.log('application', 'link-person', currentUser,
      `${application.okey}: ${application.lastName}/${application.firstName} → person ${personKey}`);
  }

  /**
   * The date of birth of a person (StoreDate), or '' when unknown. It lives only in the address vault
   * (`dob` channel, privileged read — the applications list is privileged-only).
   */
  public async readPersonDateOfBirth(personKey: string): Promise<string> {
    const query = getSystemQuery(this.env.tenantId);
    query.push({ key: 'addressChannel', operator: '==', value: 'dob' });
    query.push({ key: 'parentKey', operator: '==', value: 'person.' + personKey });
    try {
      const addresses = await firstValueFrom(
        this.firestoreService.searchData<AddressModel>(AddressCollection, query, 'isFavorite', 'desc')
      );
      return addresses[0]?.dob ?? '';
    } catch {
      return '';
    }
  }

  /**
   * «Zusammenführen» (spec 1.152 §9): `keep` takes every empty field from `drop` (mergeApplications),
   * then `drop` is archived (getDeletePatch) with a note and its open task is closed.
   * Returns the merged application, or undefined when the write failed.
   */
  public async merge(keep: ApplicationModel, drop: ApplicationModel, currentUser?: UserModel): Promise<ApplicationModel | undefined> {
    if (keep.okey === drop.okey) return undefined;
    const { merged } = mergeApplications(keep, drop);
    merged.index = getApplicationIndex(merged);
    const keptKey = await this.firestoreService.updateModel<ApplicationModel>(
      ApplicationCollection, merged, false, '', this.i18n.merge_error(), currentUser
    );
    if (!keptKey) return undefined;

    const note = `zusammengeführt in ${keep.okey}`;
    drop.notes = drop.notes ? `${drop.notes}\n${note}` : note;
    Object.assign(drop, getDeletePatch(drop.tenants, this.env.tenantId));
    const droppedKey = await this.firestoreService.updateModel<ApplicationModel>(
      ApplicationCollection, drop, false, this.i18n.merge_conf(), this.i18n.merge_error(), currentUser
    );
    // a failed archive stops here (error toast shown): no task close, and a retry starts from the reloaded drop
    if (!droppedKey) return undefined;
    // only an open drop still has an open task (accept/deny/cancel closed the others); when the kept
    // application took that task over (it had none), the task stays open with it
    if (isOpenApplication(drop) && drop.taskKey && drop.taskKey !== merged.taskKey) {
      await this.closeLinkedTask(drop, currentUser, note);
    }
    void this.activityService.log('application', 'merge', currentUser,
      `${drop.okey} → ${keep.okey}: ${merged.lastName}/${merged.firstName}`);
    return merged;
  }

  /** «Beenden: abgebrochen» — the club ends it (or the applicant dropped out of the course); the applicant is told. */
  public async abort(application: ApplicationModel, reason: string, currentUser?: UserModel): Promise<void> {
    if (!await this.closeApplication(application, 'closed.aborted', reason, currentUser)) return;
    await showToast(this.toastController, this.i18n.abort_conf());
    void this.sendDecisionMail('application.denied', application, currentUser);
    void this.activityService.log('application', 'abort', currentUser,
      `${application.okey}: ${application.lastName}/${application.firstName} → closed.aborted`);
  }

  /** «Beenden: abgesagt» — the applicant withdrew; no mail (they told us). */
  public async decline(application: ApplicationModel, reason: string, currentUser?: UserModel): Promise<void> {
    if (!await this.closeApplication(application, 'closed.declined', reason, currentUser)) return;
    await showToast(this.toastController, this.i18n.decline_conf());
    void this.activityService.log('application', 'decline', currentUser,
      `${application.okey}: ${application.lastName}/${application.firstName} → closed.declined`);
  }

  /*----------- Private helpers ----------- */

  /**
   * The application became an alias of its person: its log (comments) moves to the person, where the
   * person's own history continues. Comments written later land there directly (applicationCommentParentKey).
   */
  private async moveLogToPerson(application: ApplicationModel): Promise<void> {
    if (!application.personKey) return;
    try {
      await this.commentService.moveToParent(`${ApplicationModelName}.${application.okey}`, applicationCommentParentKey(application));
    } catch (err) {
      console.warn('ApplicationService.moveLogToPerson: the log stays on the application', err);
    }
  }

  /** Creates the applicant's person, addresses and (youth) parent; returns their keys. Writes nothing on the application. */
  private async provisionPerson(application: ApplicationModel, currentUser?: UserModel): Promise<RecordedPersons> {
    const tenantId = this.env.tenantId;
    const kid      = toPersonModel(application, tenantId);
    const kidsKey  = await this.personService.create(kid, currentUser);
    if (!kidsKey) throw new Error('ApplicationService.provisionPerson: personService.create failed');

    await this.createApplicantAddresses(application, kidsKey, currentUser);

    // Defensive: a youth application without any guardian name (e.g. an old form that hid the guardian block
    // for 18/19-year-olds) must not create a nameless parent person — the memberAdmin adds the parent by hand.
    const hasParentName = !!application.parentFirstName?.trim() || !!application.parentLastName?.trim();
    if (application.applicationAs === 'youth' && hasParentName) {
      const parentKey = await this.provisionYouthExtras(application, kidsKey, kid, tenantId, currentUser);
      return { personKey: kidsKey, parentKey };
    }
    return { personKey: kidsKey };
  }

  /**
   * An application write without any toast; the caller tells the user. Returns the key, or undefined
   * when the write failed (updateModel never throws).
   */
  private async writeSilently(application: ApplicationModel, currentUser?: UserModel): Promise<string | undefined> {
    application.index = getApplicationIndex(application);
    return this.firestoreService.updateModel<ApplicationModel>(
      ApplicationCollection, application, false, '', '', currentUser, true
    );
  }

  private async createApplicantAddresses(
    app: ApplicationModel, kidsKey: string, currentUser?: UserModel
  ): Promise<void> {
    const parentKey = 'person.' + kidsKey;
    if (app.email) {
      const a = createFavoriteAddress('email', 'home', app.email, this.env.tenantId);
      a.parentKey = parentKey;
      await this.addressService.create(a, currentUser);
    }
    if (app.phone) {
      const a = createFavoriteAddress('phone', 'home', app.phone, this.env.tenantId);
      a.parentKey = parentKey;
      await this.addressService.create(a, currentUser);
    }
    if (app.streetName) {
      const a = createFavoriteAddress('postal', 'home', app.streetName, this.env.tenantId,
        app.streetNumber, '', app.zipCode, app.city, app.countryCode);
      a.parentKey = parentKey;
      await this.addressService.create(a, currentUser);
    }
  }

  /** Creates the parent with addresses and the parent-child relation; returns the parent's person key. */
  private async provisionYouthExtras(
    app: ApplicationModel,
    kidsKey: string,
    kid: ReturnType<typeof toPersonModel>,
    tenantId: string,
    currentUser?: UserModel
  ): Promise<string> {
    const parent     = newParentPerson(app, tenantId);
    const parentsKey = await this.personService.create(parent, currentUser);
    if (!parentsKey) throw new Error('ApplicationService.accept: parent personService.create failed');

    if (app.parentEmail) {
      const a = createFavoriteAddress('email', 'home', app.parentEmail, tenantId);
      a.parentKey = 'person.' + parentsKey;
      await this.addressService.create(a, currentUser);
    }
    if (app.parentPhone) {
      const a = createFavoriteAddress('phone', 'home', app.parentPhone, tenantId);
      a.parentKey = 'person.' + parentsKey;
      await this.addressService.create(a, currentUser);
    }
    if (app.streetName) {
      const a = createFavoriteAddress('postal', 'home', app.streetName, tenantId,
        app.streetNumber, '', app.zipCode, app.city, app.countryCode);
      a.parentKey = 'person.' + parentsKey;
      await this.addressService.create(a, currentUser);
    }

    const rel = new PersonalRelModel(tenantId);
    rel.subjectKey       = parentsKey;
    rel.subjectFirstName = parent.firstName;
    rel.subjectLastName  = parent.lastName;
    rel.subjectGender    = parent.gender;
    rel.objectKey        = kidsKey;
    rel.objectFirstName  = kid.firstName;
    rel.objectLastName   = kid.lastName;
    rel.objectGender     = kid.gender;
    rel.type             = 'parentChild';
    await this.personalRelService.create(rel, currentUser);

    await this.applyParentChannel('email', app.email, app.parentEmail, kidsKey, tenantId, currentUser);
    await this.applyParentChannel('phone', app.phone, app.parentPhone, kidsKey, tenantId, currentUser);
    return parentsKey;
  }

  private async applyParentChannel(
    channel: 'email' | 'phone',
    kidValue: string,
    parentValue: string,
    kidsKey: string,
    tenantId: string,
    currentUser?: UserModel
  ): Promise<void> {
    if (!kidValue && !parentValue) return;
    if (!parentValue) return;

    const a = createFavoriteAddress(channel, 'custom', parentValue, tenantId);
    a.addressUsageLabel = 'Eltern';
    a.parentKey         = 'person.' + kidsKey;

    if (kidValue) {
      a.isFavorite = false;
      a.isCc       = true;
    }
    await this.addressService.create(a, currentUser);
  }

  /**
   * Ends the application and closes its linked task. Returns undefined when the write failed (update()
   * told the user): the application is then still open, and the caller must neither confirm nor send a mail.
   */
  private async closeApplication(
    application: ApplicationModel,
    state: ApplicationState,
    reason: string,
    currentUser?: UserModel
  ): Promise<string | undefined> {
    const { state: stateBefore, closedAt, closeReason, index } = application;
    application.state       = state;
    application.closedAt    = new Date().toISOString();
    application.closeReason = reason;
    const key = await this.update(application, currentUser);
    if (!key) {
      Object.assign(application, { state: stateBefore, closedAt, closeReason, index });
      return undefined;
    }
    await this.closeLinkedTask(application, currentUser);
    return key;
  }

  private async closeLinkedTask(application: ApplicationModel, currentUser?: UserModel, reason = application.closeReason): Promise<void> {
    if (!application.taskKey) return;
    const task = await firstValueFrom(this.taskService.read(application.taskKey));
    if (!task) return;
    task.state          = 'closed';
    task.completionDate = getTodayStr();
    if (reason) {
      task.notes = `${task.notes}\n[${application.state}] ${reason}`.trim();
    }
    await this.taskService.update(task, currentUser);
  }

  private async createApplicationTask(
    application: ApplicationModel,
    currentUser?: UserModel
  ): Promise<string | undefined> {
    const task    = new TaskModel(this.env.tenantId);
    task.name     = `Antrag: ${application.firstName} ${application.lastName} (${application.applicationAs})`;
    task.author   = currentUser ? getAvatarInfo(currentUser, 'user-person') : undefined;
    task.assignee = await this.resolveApplicationApprover();
    task.tags     = `application,${application.applicationAs}`;
    task.priority = 'medium';
    task.dueDate  = addWorkDays(getTodayStr(), 7);
    return this.taskService.create(task, currentUser);
  }

  private async resolveApplicationApprover(): Promise<AvatarInfo | undefined> {
    const today          = getTodayStr();
    const responsibilities = await this.responsibilityService.listOnce();
    const resp = responsibilities.find(r =>
      r.name === 'application' &&
      isValidAt(r.validFrom, r.validTo, today)
    );
    if (!resp) return undefined;
    if (resp.delegateAvatar && isValidAt(resp.delegateValidFrom, resp.delegateValidTo, today)) {
      return resp.delegateAvatar;
    }
    return resp.responsibleAvatar;
  }

  private async sendConfirmationMail(app: ApplicationModel): Promise<void> {
    const { to, cc } = this.resolveConfirmationRecipients(app);
    if (!to) return;
    try {
      await this.sendEmailFn({
        to: [to],
        cc: cc.length > 0 ? cc : undefined,
        appId: this.env.appId,
        subject: 'Wir haben Ihren Antrag erhalten',
        html: '',
        // from omitted: the sendEmail CF supplies the app's verified sender address.
        provider: 'mailtrap_api',
        template: 'application.confirmation',
      });
      await showToast(this.toastController, this.i18n.mail_conf());
    } catch {
      await showToast(this.toastController, this.i18n.mail_failed());
    }
  }

  private resolveConfirmationRecipients(app: ApplicationModel): { to: string; cc: string[] } {
    if (app.applicationAs !== 'youth') {
      return { to: app.email, cc: [] };
    }
    if (app.email && app.parentEmail) return { to: app.email, cc: [app.parentEmail] };
    if (app.email)       return { to: app.email, cc: [] };
    if (app.parentEmail) return { to: app.parentEmail, cc: [] };
    return { to: '', cc: [] };
  }

  private async sendDecisionMail(
    template: string,
    app: ApplicationModel,
    currentUser?: UserModel
  ): Promise<void> {
    const to = app.email || app.parentEmail;
    if (!to) return;
    const cc: string[] = (app.email && app.parentEmail) ? [app.parentEmail] : [];
    try {
      await this.sendEmailFn({
        to: [to],
        cc: cc.length > 0 ? cc : undefined,
        appId: this.env.appId,
        subject: template === 'application.accepted'
          ? this.i18n.mail_accepted()
          : this.i18n.mail_rejected(),
        html: '',
        // from omitted: the sendEmail CF supplies the app's verified sender address.
        provider: 'mailtrap_api',
        template,
      });
      await showToast(this.toastController, this.i18n.mail_decision_conf());
    } catch {
      await showToast(this.toastController, this.i18n.mail_failed());
    }
  }
}
