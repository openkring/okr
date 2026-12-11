import { DEFAULT_INDEX, DEFAULT_KEY, DEFAULT_NAME, DEFAULT_NOTES, DEFAULT_TAGS, DEFAULT_TENANTS } from '@okr/shared-constants';
import { OkrModel, NamedModel, SearchableModel, TaggedModel } from './base.model';
import { AVATAR_INFO_SHAPE, AvatarInfo } from './avatar-info';

/**
 * A group is a collection of persons (members), typically part of an organization.
 * They optionally share a common: Content, Chat, Calendar, Tasks, Files.
 * Groups can be administered by a GroupAdmin. This person can open additional groups and add/remove members.
 */
export class GroupModel implements OkrModel, NamedModel, SearchableModel, TaggedModel {
  public okey = DEFAULT_KEY; // unique
  public name = DEFAULT_NAME;

  /**
   * Was dieses Dokument ist:
   * - 'group' (Vorgabe): eine gefuehrte Vereinsgruppe — im Gruppenverzeichnis, im Orgchart,
   *   in Auswahllisten, mit Inhalt/Kalender/Dateien.
   * - 'chat': ein von einem Mitglied angelegter Ad-hoc-Chat. Traegt nur den Matrix-Raum,
   *   erscheint ausschliesslich in der Chatliste und in keiner Gruppenoberflaeche.
   * - 'pinboard': eine Pinnwand (spec 2026-10-11-chat-pinnwand-spec.md) — alle schreiben an
   *   alle, Antworten gehen privat an den Absender. Mitglieder kommen aus `sourceGroupKeys`.
   * - 'newsletter': ein Newsletter-Verteiler (spec 1.169). Die Abonnenten stehen in
   *   `newsletterSubscriptions`, nicht in `memberships`; die Gruppe traegt nur Name und Admins.
   *
   * ACHTUNG beim Lesen: Firestore liefert rohe Dokumente, dieser Initialisierer laeuft dabei
   * NICHT. Jede bestehende Gruppe traegt `undefined`. Immer als `kind ?? 'group'` lesen —
   * ein `?? 'chat'` wuerde den ganzen Bestand aus dem Gruppenverzeichnis kippen.
   */
  public kind: GroupKind = 'group';

  public notes = DEFAULT_NOTES;
  public tags = DEFAULT_TAGS;
  public icon = 'group';

  /**
   * One teaser line shown under the name on a group card (TilesSection with source 'groups').
   * Absent on legacy docs — read as `subTitle ?? ''`.
   */
  public subTitle = '';
  /**
   * The group's own colour as a css hex value (`#59A3BF`), the background of its card. '' = the
   * section's default. Absent on legacy docs — read as `color ?? ''`.
   */
  public color = '';

  public hasContent = true; // page id = id
  public hasChat = true; // chat id = id
  public hasCalendar = true; // calendar id = id
  public hasTasks = true; // task id = id
  public hasFiles = true; // path of root folder = groups/id
  public filesFolder = '';
  public hasMembers = true;

  /**
   * Public contact address of the group, typically a club alias (e.g. vorstand@club.ch); may be
   * published. Absent on legacy docs — read as `email ?? ''` (spec 1.186).
   */
  public email = '';
  /**
   * true ⇒ the sync keeps `email` as a mail alias at the mail provider that forwards to the group's
   * members. `email` stays the published address either way. Absent on legacy docs — read as
   * `hasManagedAlias ?? false` (spec 1.186).
   */
  public hasManagedAlias = false;

  /**
   * The Matrix room ID (`!opaque:server`) of this group's chat, persisted the first
   * time the room is resolved or created by a Cloud Function. All Matrix CFs resolve
   * the room by this field first, so every CF agrees on a single room and duplicate
   * rooms can no longer be created when the alias/name lookup is ambiguous.
   * Empty until the group's chat is first accessed.
   */
  public matrixRoomId = '';

  // first admin is the also the main contact
  public admins: AvatarInfo[] = [];
  // Server-maintained mirror of admins[].key (exact case) by the onGroupDocWritten trigger, so firestore.rules can test adminship with `in`. Never write from the client.
  public adminKeys: string[] = [];
  // Server-maintained mirror of the person keys with an active membership in this group
  // (memberships with orgKey == group okey, active today). Never write from the client.
  // Legacy groups read it as undefined — coalesce `?? []`.
  public memberKeys: string[] = [];

  // hierarchy
  public parentKey = DEFAULT_KEY;
  public parentName = DEFAULT_NAME;
  public parentModelType: 'org' | 'group' = 'org';

  /**
   * Comma-separated list of RoleName values (e.g. 'registered,privileged').
   * Users who have any of these roles can access this group's calendar and chat
   * even if they are not members. Empty string means members-only access (default).
   */
  public visibility = '';

  /**
   * Controls who receives notifications for this group's chat.
   * - 'memberOnly': only registered group members are notified (default).
   * - 'membersAndMatchingVisibility': members + users whose roles match `visibility` are notified.
   */
  public notifyType: 'memberOnly' | 'membersAndMatchingVisibility' = 'memberOnly';

  /**
   * How a non-member reaches this group's chat (members are unaffected and always
   * land in the shared group room).
   * - 'shared' (default): the non-member is force-joined into the group room itself.
   *   Everyone in the room reads everything — right for open, topical rooms
   *   (a training course, a project).
   * - 'ask': the non-member gets their own room with the whole group — one room per
   *   (person, group), reused across conversations. Right for a group that must be
   *   reachable by everyone but whose traffic is confidential per requester:
   *   Notfall, Support, Vorstand, Kommissionen. Notification scope follows room
   *   membership, so only the group plus that one person are notified.
   * - 'members': only members (and the group's own admins) may enter at all — a
   *   non-member's request is refused. Right for a closed circle whose chat should
   *   mirror the member list exactly (a boat crew, a committee).
   *
   * Why 'members' is a chatMode value and not a separate boolean: the three are
   * mutually exclusive answers to one question — what a NON-member gets — and a
   * second flag would create combinations ('ask' + closed?) with no meaning.
   *
   * Note 'shared' and 'ask' both admit non-members permanently and nothing ever
   * removes them, so a group room drifts from its member list over time. AOC ›
   * Chat › "Nicht-Mitglieder in Gruppen-Chats" reports and prunes that drift
   * (auditGroupRoomMembers / pruneGroupRoomExtras).
   */
  public chatMode: 'shared' | 'ask' | 'members' = 'shared';

  /**
   * Wer im gemeinsamen Raum dieser Gruppe schreiben darf. Dritte Achse neben `chatMode`
   * (Zutritt) und `notifyType` (Reichweite der Benachrichtigung); alle drei sind unabhängig
   * und kombinierbar.
   * - 'all' (Vorgabe): jede Person im Raum schreibt — der normale Gruppenchat.
   * - 'privileged': nur `admin`/`privileged` des Tenants schreiben; alle anderen lesen und
   *   reagieren. Der Kanal «alle Mitglieder erreichen». AUSDRÜCKLICH NICHT die Admins der
   *   Gruppe (`admins[]`) — siehe 2026-08-25-participant-messaging-spec.md §3.2b.
   *
   * ACHTUNG beim Lesen: Firestore liefert rohe Dokumente, dieser Initialisierer läuft dabei
   * NICHT. Jede bestehende Gruppe trägt `undefined`. Immer als `postPolicy ?? 'all'` lesen —
   * ein `?? 'privileged'` würde den ganzen Bestand lautlos stummschalten.
   */
  public postPolicy: 'all' | 'privileged' = 'all';

  /**
   * Nur `kind: 'pinboard'`: die Gruppen, deren Mitglieder zur Pinnwand gehoeren. Neue
   * Mitglieder dieser Gruppen kommen dazu (bei `joinMode: 'optOut'`), wer aus allen austritt,
   * faellt heraus. Nie eine Pinnwand oder ein Ad-hoc-Chat. Lesen als `sourceGroupKeys ?? []`.
   */
  public sourceGroupKeys: string[] = [];

  /**
   * Nur `kind: 'pinboard'`: 'optOut' (Vorgabe) = alle aus den Quellgruppen sind drin und
   * koennen austreten; 'optIn' = die Pinnwand wird angeboten, man tritt selbst bei.
   * Lesen als `joinMode ?? 'optOut'`.
   */
  public joinMode: PinboardJoinMode = 'optOut';

  /** Nur `kind: 'pinboard'`: «Antworten an alle zulassen». Lesen als `allowReplyAll ?? false`. */
  public allowReplyAll = false;

  /**
   * Nur `kind: 'newsletter'`: wer den Newsletter sehen und abonnieren kann. 'group' = nur die
   * Mitglieder der Elterngruppe, 'tenant' = alle des Mandanten, 'public' = alle.
   * Lesen als `newsletterScope ?? 'tenant'`.
   */
  public newsletterScope: NewsletterScope = 'tenant';

  /**
   * Nur Gruppen (`kind: 'group'`): die Gruppe besitzt einen eigenen Newsletter
   * (Dokument `<groupKey>-newsletter`). Lesen als `hasNewsletter ?? false`.
   */
  public hasNewsletter = false;

  public tenants: string[] = DEFAULT_TENANTS;
  public isArchived = false;
  public index = DEFAULT_INDEX;

  constructor(tenantId: string) {
    this.tenants = [tenantId];
  }
}

export type GroupKind = 'group' | 'chat' | 'pinboard' | 'newsletter';
export type NewsletterScope = 'group' | 'tenant' | 'public';
export type PinboardJoinMode = 'optOut' | 'optIn';

export const GroupCollection = 'groups';
export const GroupModelName = 'group';
