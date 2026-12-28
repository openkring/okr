import { DEFAULT_EMAIL, DEFAULT_INDEX, DEFAULT_KEY, DEFAULT_NAME, DEFAULT_NOTES, DEFAULT_TAGS, DEFAULT_TENANTS } from '@okr/shared-constants';
import { OkrModel, SearchableModel, TaggedModel } from './base.model';
import { DiaryConsent } from './diary-target.model';
import { AvatarUsage } from './enums/avatar-usage.enum';
import { CalendarSmallScreenView } from './enums/calendar-small-screen-view.enum';
import { StartPage } from './enums/start-page.enum';
import { DEFAULT_DELIVERY_CHANNELS, DeliveryChannel } from './enums/delivery-type.enum';
import { DefaultLanguage } from './enums/language.enum';
import { NameDisplay } from './enums/name-display.enum';
import { defaultNotifications, NotificationSettings } from './notification-settings.model';
import { PersonSortCriteria } from './enums/person-sort-criteria.enum';
import { PrivacyUsage } from './enums/privacy-usage.enum';
import { Roles } from './roles';

/** The answer to «KI von Google»; '' = not asked yet. */
export type AiConsent = '' | 'granted' | 'declined';

export class UserModel implements OkrModel, TaggedModel, SearchableModel {
  public okey = DEFAULT_KEY;
  public loginEmail = DEFAULT_EMAIL; // Firebase Auth Login Email — real, or synthetic <loginId>@login.<domain>
  public loginId = '';               // Benutzername, unique per tenant, written only by Cloud Functions
  public personKey = DEFAULT_KEY; // PersonModel.okey
  public firstName = DEFAULT_NAME;
  public lastName = DEFAULT_NAME;
  public tenants = DEFAULT_TENANTS; // user has always exactly one tenant
  public isArchived = false;
  public notes = DEFAULT_NOTES;
  public index = DEFAULT_INDEX;
  public tags = DEFAULT_TAGS;

  // authorization
  public roles: Roles = {};

  // settings
  public userLanguage = DefaultLanguage;
  public avatarUsage = AvatarUsage.PhotoFirst; // PhotoFirst
  public gravatarEmail = DEFAULT_EMAIL;
  public nameDisplay = NameDisplay.FirstLast; // FirstLast
  public personSortCriteria = PersonSortCriteria.Lastname; // Lastname
  public smallScreenCalendarView = CalendarSmallScreenView.List; // List; legacy docs lack it
  public startPage = StartPage.Default; // Default = app-config.rootUrl; legacy docs lack it
  // spec 1.158 — opt-in: a Logbuch trip start offers the Notfall page; legacy docs lack it (= false)
  public emergencyOnDeparture = false;
  // spec 1.158 — okey of the open Logbuch trip this user is crew on; '' = none. Only the trips trigger writes it
  public activeTripKey = '';
  // «Wetter» (2026-12-21) — the places of the weather page's segments, in order (FK → locations); [] = the page's own places
  public weatherLocationKeys: string[] = [];
  public newsDelivery: DeliveryChannel[] = [...DEFAULT_DELIVERY_CHANNELS];
  public invoiceDelivery: DeliveryChannel[] = [...DEFAULT_DELIVERY_CHANNELS];
  // spec 1.241 — the choice per source; [] = off. Read with `notificationChannels`: legacy docs lack it
  public notifications: NotificationSettings = defaultNotifications();
  // spec 1.77 §12.3 — the diaries this user allowed to collect from this app; only `setDiaryConsent` writes it
  public diaryConsents: DiaryConsent[] = [];
  public showArchivedData = false;
  public showDebugInfo = false;
  public showHelpers = true;

  // privacy restrictions
  public usageImages = PrivacyUsage.Public;
  public usageDateOfBirth = PrivacyUsage.Restricted;
  public usagePostalAddress = PrivacyUsage.Restricted;
  public usageEmail = PrivacyUsage.Restricted;
  public usagePhone = PrivacyUsage.Restricted;
  public usageName = PrivacyUsage.Restricted;
  public srvEmail = true;

  // privacy-policy acceptance
  public policyAcceptedVersion = ''; // AppConfig.privacyPolicyVersion the user accepted
  public policyAcceptedAt = '';      // store date (yyyymmdd)

  // terms-of-use acceptance (Kring portal); legacy docs lack both (= '')
  public termsAcceptedVersion = '';  // TERMS_OF_USE_VERSION the user accepted
  public termsAcceptedAt = '';       // store date (yyyymmdd)

  // consent to Google AI (spec 1.179); legacy docs lack all three (= ''). Read with `hasAiConsent`, written only by its own patch
  public aiConsent: AiConsent = '';
  public aiConsentVersion = '';      // AI_CONSENT_VERSION of the question that was answered
  public aiConsentAt = '';           // store date (yyyymmdd)

  constructor(tenantId: string) {
    this.tenants = [tenantId];
  }
}

/**
 * The user without the fields that are not written with the whole model: `diaryConsents` (`setDiaryConsent`,
 * spec 1.77 D-R10) and `activeTripKey` (the trips trigger, spec 1.158), which only Cloud Functions write and the rules
 * deny in a self-update, and `notifications` (spec 1.241), which is written per path. The old `newsDelivery` and
 * `invoiceDelivery` belong to old app versions: a stale copy would make the bridge undo a newer choice. A form copy of
 * any of them may be stale. The same goes for the AI consent (spec 1.179): a form opened earlier must not undo a «no». `updateModel` merges, so leaving them out keeps the stored values.
 */
export function withoutServerFields(user: UserModel): UserModel {
  const copy = { ...user };
  delete (copy as Partial<UserModel>).diaryConsents;
  delete (copy as Partial<UserModel>).activeTripKey;
  delete (copy as Partial<UserModel>).notifications;
  delete (copy as Partial<UserModel>).newsDelivery;
  delete (copy as Partial<UserModel>).invoiceDelivery;
  delete (copy as Partial<UserModel>).aiConsent;
  delete (copy as Partial<UserModel>).aiConsentVersion;
  delete (copy as Partial<UserModel>).aiConsentAt;
  return copy;
}

export const UserCollection = 'users';
export const UserModelName = 'user';
