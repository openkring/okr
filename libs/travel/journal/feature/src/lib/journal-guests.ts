import { EnvironmentInjector, inject, Injectable, runInInjectionContext } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { Capacitor } from '@capacitor/core';
import { Network } from '@capacitor/network';
import { Share } from '@capacitor/share';
import { ActionSheetController, AlertController, ModalController, ToastController } from '@ionic/angular';

import { DEFAULT_LABEL, DEFAULT_TAGS } from '@okr/shared-constants';
import { AvatarInfo } from '@okr/shared-models';
import { AppStore, ModelSelectService } from '@okr/shared-feature';
import { TemplateService } from '@okr/content-pdf-template-data-access';
import { emailLayoutOptions } from '@okr/content-pdf-template-util';
import { copyToClipboardDeferred, okrPrompt } from '@okr/shared-util-angular';
import { fill } from '@okr/shared-util-core';
import { GuestLinkView, guestErrorOf, InviteUnlistedError, JournalGuestService } from '@okr/travel-journal-data-access';
import { JournalGuestName, JournalGuestNameModal, NoticeBannerChoice, NoticeLayoutChoice, NoticeModal } from '@okr/travel-journal-ui';
import { GuestName, HeldLinkState, heldGuestLink, isEmailShape, journalPersonRows, JournalPersonRow, NoticeToSend, reconciledGuest, splitGuestLinksWithoutRow } from '@okr/travel-journal-util';

import { showJournalError } from './journal-errors';
import { JournalSectionPicker } from './journal-section-picker';
import { JournalStore } from './journal.store';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Which list the «Autoren verwalten» / «Gäste verwalten» modal shows (spec 1.154 §9). */
export type JournalPeopleMode = 'authors' | 'guests';

/** A modal row: the person, their email (authors only see it), and for a guest the link state, as text and as `linkState`. */
export interface JournalPeopleRow extends JournalPersonRow { state: string; linkState: HeldLinkState }

/**
 * Web Share is missing («Share API not available in this browser», from Capacitor's web Share) or refused
 * (NotAllowedError: the tap no longer counts after the link was created on the server).
 */
function isShareUnavailable(error: unknown): boolean {
  const message = String((error as Error)?.message ?? '').toLowerCase();
  return message.includes('not available') || message.includes('unavailable') || (error as { name?: unknown })?.name === 'NotAllowedError';
}

/**
 * Author and guest actions of a journal (spec 1.113 §7, plan 7; the «Autoren/Gäste verwalten» modal since 1.154 §9):
 * add a guest (person picker, with an email when the person has none), share the personal link, set how long it
 * works, block access, remove (confirmed); add and remove co-authors.
 */
/** Key prefix of the journal mail layouts (`email-layout-journal_<tenant>`, `email-layout-journal-<journalKey>_<tenant>`). */
const JournalLayoutPrefix = 'email-layout-journal';

@Injectable({ providedIn: 'root' })
export class JournalGuestsSheet {
  private readonly store = inject(JournalStore);
  private readonly guestService = inject(JournalGuestService);
  private readonly modelSelectService = inject(ModelSelectService);
  private readonly actionSheetController = inject(ActionSheetController);
  private readonly toastController = inject(ToastController);
  private readonly modalController = inject(ModalController);
  private readonly alertController = inject(AlertController);
  private readonly appStore = inject(AppStore);
  private readonly injector = inject(EnvironmentInjector);
  private readonly templateService = inject(TemplateService);
  /** The names typed for an email invite in this session, by link url: for a guest whose record is still missing. */
  private readonly invitedNames = new Map<string, GuestName>();

  /**
   * «Gäste benachrichtigen» (plan 8): the server collects what changed since the last notice and proposes a
   * text; the author may change it and sends it. Nothing goes out automatically.
   */
  public async notify(journalKey: string): Promise<void> {
    const i18n = this.store.i18n;
    if (!(await Network.getStatus()).connected) {
      await this.toast(i18n.notice_offline());
      return;
    }
    try {
      const preview = await this.guestService.previewNotice(journalKey);
      if (preview.recipients.email === 0) {
        await this.toast(i18n.notice_no_guests());
        return;
      }
      // an email-only guest may have no name on the server
      const guests = (preview.guests ?? []).map((g) => ({ ...g, name: g.name || i18n.people_guest_placeholder() }));
      const modal = await this.modalController.create({
        component: NoticeModal,
        componentProps: {
          notice: { subject: preview.subject, text: preview.text }, recipientCount: preview.recipients.email, mutedCount: preview.recipients.muted, guests,
          layouts: await this.noticeLayouts(),
          pickBanner: () => this.pickBanner(journalKey),
          renderPreview: (n: NoticeToSend) => this.guestService.renderNotice(journalKey, n),
        },
      });
      await modal.present();
      const { data, role } = await modal.onWillDismiss<NoticeToSend>();
      if (role !== 'confirm' || !data) return;
      const sent = await this.guestService.sendNotice(journalKey, data);
      await this.toast(fill(i18n.notice_sent(), { count: sent.email }));
    } catch (error) {
      if (guestErrorOf(error).code === 'resource-exhausted') await this.toast(i18n.notice_too_soon());
      else await showJournalError(this.toastController, i18n, error);
    }
  }

  /**
   * The tenant's further email templates for the notice (1.234), as the Versand offers them. Standard and plain are
   * offered by the modal itself, the journal layouts are its default ('' = this journal's, else the tenant's), so they
   * are left out here. None when the list cannot be read: the journal template still works.
   */
  private async noticeLayouts(): Promise<NoticeLayoutChoice[]> {
    const templates = await firstValueFrom(this.templateService.listEmailTemplates());
    return emailLayoutOptions(templates, this.appStore.tenantId())
      .filter((o) => !o.key.startsWith(JournalLayoutPrefix))
      .map((o) => ({ key: o.key, name: o.name }));
  }

  /**
   * A banner for the notice (1.234): one of the journal's photos, no import — the server must already have it. A photo
   * still waiting to upload is sent with the layout's banner (the server does not know it yet).
   */
  private async pickBanner(journalKey: string): Promise<NoticeBannerChoice | undefined> {
    const picker = runInInjectionContext(this.injector, () => new JournalSectionPicker(journalKey, ''));
    const [image] = await picker.pick('image', false);
    return image ? { key: image.label, thumbUrl: picker.thumbnailUrl(image) } : undefined;
  }

  /**
   * The globe on the journal page (1.234): the author's own guest link, so the author sees the page exactly as the
   * guests do. Online only — the guest page is loaded from the server. An author without a link of their own gets one
   * (it is listed then in «Gäste verwalten» like a guest's link). Undefined after a message when it cannot open.
   */
  public async guestPageUrl(journalKey: string): Promise<string | undefined> {
    const i18n = this.store.i18n;
    const me = this.store.author()?.personKey;
    if (!me) return undefined;
    if (!(await Network.getStatus()).connected) {
      await this.toast(i18n.guest_page_offline());
      return undefined;
    }
    try {
      const own = (await this.guestService.links(journalKey)).find((l) => l.personKey === me && !l.revokedAt);
      return (own ?? await this.guestService.createLink(journalKey, me)).url;
    } catch (error) {
      await showJournalError(this.toastController, i18n, error);
      return undefined;
    }
  }

  /**
   * The rows of the «Autoren/Gäste verwalten» modal. Online only — links and emails live behind a callable.
   * Authors: the journal's author list (yourself when nobody was added yet); only co-authors other than the creator
   * and yourself are removable. Guests: a live link of a person who is no longer on the guest list stays visible, so
   * it can still be blocked; only this session's own unlisted email invite is written (spec 1.232 §5.7, `reconcileGuests`). Emails
   * come from `people()`, which lists authors and guests holding a link (ruling R9): a guest without a link has no
   * email row yet and shows «noch kein Link» rather than the «keine E-Mail» warning.
   */
  public async rows(journalKey: string, mode: JournalPeopleMode): Promise<JournalPeopleRow[]> {
    if (mode === 'authors') {
      const me = this.store.author();
      const listed = this.store.authors(journalKey);
      const authors = listed.length > 0 || !me ? listed
        : [{ key: me.personKey, name1: me.name, name2: '', modelType: 'person', type: '', subType: '', label: me.name } as AvatarInfo];
      const emails = await this.guestService.people(journalKey);
      return journalPersonRows(authors, emails, this.store.removableAuthorKeys(journalKey), false).map((row) => ({ ...row, state: '', linkState: 'none' }));
    }
    const [linkList, emails] = await Promise.all([this.guestService.links(journalKey), this.guestService.people(journalKey)]);
    const guests = [...this.store.guests(journalKey), ...(await this.reconcileGuests(journalKey, linkList))];
    return journalPersonRows(guests, emails, guests.map((g) => g.key), true).map((row) => {
      const { state: linkState, link } = heldGuestLink(linkList, row.person.key);
      return { ...row, linkState, state: linkState === 'blocked' ? this.store.i18n.guest_state_revoked() : this.stateOf(link) };
    });
  }

  /**
   * The live links whose person has no entry in `journal.guests` (spec 1.232 §5.7). Only this session's own email
   * invite whose guest record could not be written (`invitedNames`) is added to the guest list, with the typed name.
   * Every other such link — an older removal, or an entry this device has not synced yet — is a row only (the
   * person as the client knows it, else «Gast»), still blockable and revocable, and never written: `addGuests`
   * replaces the whole array from this device's possibly stale view. A failed write still returns the row.
   */
  private async reconcileGuests(journalKey: string, linkList: GuestLinkView[]): Promise<AvatarInfo[]> {
    const placeholder = this.store.i18n.people_guest_placeholder();
    const { write, show } = splitGuestLinksWithoutRow(linkList, this.store.guests(journalKey).map((g) => g.key), new Set(this.invitedNames.keys()));
    const rows: AvatarInfo[] = [];
    for (const { personKey, url } of write) {
      const guest = reconciledGuest(personKey, this.invitedNames.get(url), this.knownName(personKey), placeholder);
      try {
        await this.store.addGuests(journalKey, [guest]);
        this.invitedNames.delete(url);
      } catch (error) {
        console.warn('journal: a guest with a link could not be added to the guest list', error);
      }
      rows.push(guest);
    }
    for (const personKey of show) rows.push(reconciledGuest(personKey, undefined, this.knownName(personKey), placeholder));
    return rows;
  }

  private knownName(personKey: string): GuestName | undefined {
    const person = this.appStore.allPersons().find((p) => p.okey === personKey);
    return person ? { firstName: person.firstName ?? '', lastName: person.lastName ?? '' } : undefined;
  }

  public async isOnline(mode: JournalPeopleMode = 'guests'): Promise<boolean> {
    if ((await Network.getStatus()).connected) return true;
    await this.toast(mode === 'authors' ? this.store.i18n.people_authors_offline() : this.store.i18n.guest_offline());
    return false;
  }

  public nameOf(person: AvatarInfo): string {
    return `${person.name1} ${person.name2}`.trim() || person.label;
  }

  private stateOf(link: GuestLinkView | undefined): string {
    const i18n = this.store.i18n;
    if (!link) return i18n.guest_state_none();
    const parts = [link.expiresAt
      ? fill(i18n.guest_state_expires(), { date: link.expiresAt.slice(0, 10).split('-').reverse().join('.') })
      : i18n.guest_state_ok()];
    if (link.mutedAt) parts.push(i18n.guest_state_muted());
    return parts.join(', ');
  }

  /**
   * Adds a guest (spec 1.154 §9, rulings R10/R14): person picker → does the person have an email? → if not, ask for
   * one (cancel = nobody is added) → the link, created with that email → only then the guest record → the link
   * through the share sheet. A failed link adds nobody (the guest is added only once an email exists).
   * The picker also takes a typed email (spec 1.232 §5.7): see `inviteByEmail`.
   */
  public async add(journalKey: string, changed: () => void): Promise<void> {
    const i18n = this.store.i18n;
    const person = await this.modelSelectService.selectPersonAvatar(DEFAULT_TAGS, DEFAULT_LABEL, true, true,
      { customAs: 'email', includeJournalGuests: true });
    if (!person) return; // cancelled
    if (!person.key) return this.inviteByEmail(journalKey, person.name2, changed);
    try {
      let email: string | undefined;
      if (!(await this.guestService.hasEmail(journalKey, person.key))) {
        const entered = await okrPrompt(this.alertController, fill(i18n.people_email_prompt(), { name: this.nameOf(person) }),
          i18n.people_email_placeholder(), i18n.save(), i18n.cancel(), undefined, 'email');
        if (entered === undefined) return;
        if (!isEmailShape(entered)) {
          await this.toast(i18n.people_email_invalid());
          return;
        }
        email = entered.trim();
      }
      const link = await this.guestService.createLink(journalKey, person.key, email);
      await this.store.addGuests(journalKey, [person]);
      changed();
      await this.share(journalKey, person, Promise.resolve(link.url));
    } catch (error) {
      await showJournalError(this.toastController, i18n, error);
    }
  }

  /**
   * Adds the members of a group: group picker → the links, all at once on the server → the guest records in one write.
   * Who is a guest already stays as they are; members without an email, and guests removed before, are left out and counted. As for a
   * single guest nobody gets a mail; there is no share sheet, because every guest has a link of their own.
   */
  public async addGroup(journalKey: string, changed: () => void): Promise<void> {
    const i18n = this.store.i18n;
    const group = await this.modelSelectService.selectGroup();
    if (!group) return; // cancelled
    try {
      const { guests, already, noEmail, blocked } = await this.guestService.addGroup(journalKey, group.okey);
      const added = await this.store.addGuests(journalKey, guests.map((g) => ({
        key: g.personKey, name1: g.firstName, name2: g.lastName, label: DEFAULT_LABEL, modelType: 'person', type: g.gender, subType: '',
      })));
      if (added > 0) changed();
      const listed = already + guests.length - added; // on this device's list, but not synced yet
      if (added + listed + noEmail + blocked === 0) {
        await this.toast(i18n.guest_group_empty());
        return;
      }
      const parts = [fill(i18n.guest_group_added(), { count: added }), fill(i18n.guest_group_listed(), { count: listed })];
      if (noEmail > 0) parts.push(fill(i18n.guest_group_no_email(), { count: noEmail }));
      if (blocked > 0) parts.push(fill(i18n.guest_group_blocked(), { count: blocked }));
      await this.toast(parts.join(' '), 6000);
    } catch (error) {
      await showJournalError(this.toastController, i18n, error);
    }
  }

  /**
   * A guest named by email alone (spec 1.232 §5.7): the name modal → `invite` (the server makes or reuses a small
   * person, links and mails it) → the guest record with the person key read back from the link list → the link
   * through the share sheet, as for a picked person. Closing the modal invites nobody.
   */
  private async inviteByEmail(journalKey: string, email: string, changed: () => void): Promise<void> {
    const i18n = this.store.i18n;
    const modal = await this.modalController.create({ component: JournalGuestNameModal, componentProps: { email } });
    await modal.present();
    const { data, role } = await modal.onWillDismiss<JournalGuestName>();
    if (role !== 'confirm' || !data) return;
    try {
      const link = await this.guestService.invite(journalKey, email, data.firstName, data.lastName);
      this.invitedNames.set(link.url, data); // kept until the guest record is written
      const guest: AvatarInfo = { key: link.personKey, name1: data.firstName, name2: data.lastName, label: DEFAULT_LABEL, modelType: 'person', type: '', subType: '' };
      await this.store.addGuests(journalKey, [guest]);
      this.invitedNames.delete(link.url);
      changed();
      await this.share(journalKey, guest, Promise.resolve(link.url));
    } catch (error) {
      if (error instanceof InviteUnlistedError) {
        // the invite went out, but no guest record yet: the next guest list adds it with these names
        this.invitedNames.set(error.url, data);
        await this.toast(i18n.people_invite_unlisted());
        return;
      }
      await showJournalError(this.toastController, i18n, error);
    }
  }

  /** Adds a co-author through the person picker (plan 4); the creator always stays an author. */
  public async addAuthor(journalKey: string, changed: () => void): Promise<void> {
    const person = await this.modelSelectService.selectPersonAvatar();
    if (!person?.key) return; // cancelled, or a free-text name without a person
    try {
      await this.store.addCoAuthor(journalKey, person);
      changed();
    } catch (error) {
      await showJournalError(this.toastController, this.store.i18n, error);
    }
  }

  /** The red «entfernen» icon of a row: always asks first (a destructive action sheet). */
  public async confirmRemove(journalKey: string, person: AvatarInfo, mode: JournalPeopleMode, changed: () => void): Promise<void> {
    if (mode === 'guests') return this.confirmRevoke(journalKey, person, true, changed);
    const i18n = this.store.i18n;
    const sheet = await this.actionSheetController.create({
      header: fill(i18n.people_author_remove_confirm(), { name: this.nameOf(person) }),
      buttons: [
        {
          text: i18n.people_author_remove(), role: 'destructive',
          handler: () => void (async () => {
            try {
              await this.store.removeAuthor(journalKey, person.key);
              changed();
            } catch (error) {
              await showJournalError(this.toastController, i18n, error);
            }
          })(),
        },
        { text: i18n.cancel(), role: 'cancel' },
      ],
    });
    await sheet.present();
  }

  /**
   * The per-guest sheet (removing is the row's red icon); `changed` runs after an action that alters a link. A blocked
   * guest has no link that could get an end date.
   */
  public async guestActions(journalKey: string, guest: AvatarInfo, linkState: HeldLinkState, changed: () => void): Promise<void> {
    const i18n = this.store.i18n;
    const sheet = await this.actionSheetController.create({
      header: this.nameOf(guest),
      buttons: [
        { text: i18n.guest_share(), handler: () => void this.share(journalKey, guest).then(changed) }, // may create or reopen the link
        ...(linkState === 'blocked' ? [] : [{ text: i18n.guest_expiry(), handler: () => void this.expiry(journalKey, guest, changed) }]),
        { text: i18n.guest_revoke(), role: 'destructive', handler: () => void this.confirmRevoke(journalKey, guest, false, changed) },
        { text: i18n.cancel(), role: 'cancel' },
      ],
    });
    await sheet.present();
  }

  // The three actions of the page with the visits. Each resolves once the author cancelled or the server has answered;
  // `changed` runs after a failure too, as a co-author may have changed the link meanwhile.

  /** «Zugang sperren»: asks first, the guest stays on the list. */
  public async block(journalKey: string, guest: AvatarInfo, changed: () => void): Promise<void> {
    await this.confirmRevoke(journalKey, guest, false, changed, changed);
  }

  /** «Zugang freigeben»: the link that was blocked last works again. */
  public async letIn(journalKey: string, guest: AvatarInfo, changed: () => void): Promise<void> {
    try {
      await this.guestService.restore(journalKey, guest.key);
      changed();
    } catch (error) {
      changed();
      await this.showGuestError(error);
    }
  }

  /**
   * «Neuen Link erstellen»: asks first, then the old link ends and the new one goes to the share sheet. Does not wait
   * for the sharing: `changed` runs as soon as the new link exists, also when the author does not share it.
   */
  public async newLink(journalKey: string, guest: AvatarInfo, changed: () => void): Promise<void> {
    const i18n = this.store.i18n;
    let renewal: Promise<void> | undefined;
    const sheet = await this.actionSheetController.create({
      header: fill(i18n.access_new_link_confirm(), { name: this.nameOf(guest) }),
      buttons: [
        {
          text: i18n.access_new_link(), role: 'destructive',
          // `share` gets the pending link: the tap must still count for the clipboard
          handler: () => {
            const url = this.guestService.renew(journalKey, guest.key).then((link) => link.url);
            renewal = url.then(changed, changed); // `share` reports a failure
            void this.share(journalKey, guest, url, true);
          },
        },
        { text: i18n.cancel(), role: 'cancel' },
      ],
    });
    await sheet.present();
    await sheet.onDidDismiss();
    await renewal;
  }

  /**
   * The personal link (created on first use) through the share sheet: Messages, Mail, Signal, AirDrop … A browser
   * without Web Share (desktop Firefox, some Chromium builds) gets the link on the clipboard instead. Runs from the
   * sheet button's handler: nothing is awaited before the clipboard write starts (the tap must still count).
   * `link`: a link created already (a new guest, ruling R14); otherwise it is created (or reused) here. `renewed`: it
   * replaces one that has stopped working, so the author is told in every case that it exists.
   */
  private async share(journalKey: string, guest: AvatarInfo, link?: Promise<string>, renewed = false): Promise<void> {
    const url = link ?? this.guestService.createLink(journalKey, guest.key).then((l) => l.url);
    const web = !Capacitor.isNativePlatform();
    if (web && typeof navigator.share !== 'function') return this.copyLink(url, renewed);
    let exists = false;
    try {
      const link = await url;
      exists = true;
      await Share.share({ title: this.nameOf(guest), text: fill(this.store.i18n.guest_share_text(), { url: link }), url: link });
    } catch (error) {
      const closed = String((error as Error)?.message ?? '').toLowerCase().includes('cancel'); // the share sheet
      if (!closed) {
        if (web && isShareUnavailable(error)) return this.copyLink(url, renewed);
        return this.showLinkError(url, error, renewed);
      }
    }
    if (renewed && exists) await this.toast(this.store.i18n.access_new_link_done(), 4000); // the share sheet itself says nothing
  }

  /**
   * Why no link was handed out: a guest removed meanwhile (on another device) has to be invited again,
   * else the usual error. A `renewed` link that was created exists all the same.
   */
  private async showLinkError(url: Promise<string>, error: unknown, renewed: boolean): Promise<void> {
    const refused = await url.then(() => undefined, (e: unknown) => e);
    if (renewed && refused === undefined) return this.toast(this.store.i18n.access_new_link_unshared(), 6000);
    await this.showGuestError(refused ?? error);
  }

  private async showGuestError(error: unknown): Promise<void> {
    if (guestErrorOf(error).code === 'failed-precondition') await this.toast(this.store.i18n.guest_gone());
    else await showJournalError(this.toastController, this.store.i18n, error);
  }

  /** Browser fallback of `share`: the link on the clipboard, then a short toast. */
  private async copyLink(url: Promise<string>, renewed: boolean): Promise<void> {
    try {
      await copyToClipboardDeferred(url);
    } catch (error) {
      await this.showLinkError(url, error, renewed);
      return;
    }
    await this.toast(this.store.i18n.guests_link_copied());
  }

  private async expiry(journalKey: string, guest: AvatarInfo, changed: () => void): Promise<void> {
    const i18n = this.store.i18n;
    const set = (days: number | null) => async () => {
      try {
        const end = days === null ? null : new Date(Date.now() + days * DAY_MS).toISOString();
        try {
          await this.guestService.setExpiry(journalKey, guest.key, end);
        } catch (error) {
          if (guestErrorOf(error).code !== 'not-found') throw error;
          if (heldGuestLink(await this.guestService.links(journalKey), guest.key).state === 'blocked') {
            changed(); // a co-author blocked the guest meanwhile: a new link would let them in again
            throw error;
          }
          await this.guestService.createLink(journalKey, guest.key); // no link yet: it must exist before it can expire
          await this.guestService.setExpiry(journalKey, guest.key, end);
        }
        changed();
      } catch (error) {
        await this.showGuestError(error);
      }
    };
    const sheet = await this.actionSheetController.create({
      header: i18n.guest_expiry_title(),
      buttons: [
        { text: i18n.guest_expiry_1m(), handler: () => void set(31)() },
        { text: i18n.guest_expiry_3m(), handler: () => void set(92)() },
        { text: i18n.guest_expiry_1y(), handler: () => void set(366)() },
        { text: i18n.guest_expiry_none(), handler: () => void set(null)() },
        { text: i18n.cancel(), role: 'cancel' },
      ],
    });
    await sheet.present();
  }

  /**
   * Blocks the guest's link; `remove` also takes the guest off the list. `release` comes before that: the server deletes
   * the guest's recorded visits and archives a person `invite` created once nothing uses it (spec 1.232 §5.7). When it
   * fails, the guest stays on the list with a blocked link, so the author can remove them again. `unchanged` runs when
   * even the blocking failed. Resolves once the author cancelled or the server has answered.
   */
  private async confirmRevoke(
    journalKey: string, guest: AvatarInfo, remove: boolean, changed: () => void, unchanged?: () => void,
  ): Promise<void> {
    const i18n = this.store.i18n;
    let revocation: Promise<void> | undefined;
    const sheet = await this.actionSheetController.create({
      header: fill(i18n.guest_revoke_confirm(), { name: this.nameOf(guest) }),
      buttons: [
        {
          text: remove ? i18n.guest_remove() : i18n.guest_revoke(), role: 'destructive',
          handler: () => void (revocation = (async () => {
            let blocked = false;
            try {
              try {
                await this.guestService.revoke(journalKey, guest.key);
              } catch (error) {
                // only «no live link» means there is nothing to block; anything else must not look like success
                if (guestErrorOf(error).code !== 'not-found') throw error;
              }
              blocked = true;
              if (remove) {
                await this.guestService.release(journalKey, guest.key);
                await this.store.removeGuest(journalKey, guest.key);
              }
              changed();
            } catch (error) {
              if (blocked) changed(); // the list shows that the link no longer works
              else unchanged?.();
              await showJournalError(this.toastController, i18n, error);
            }
          })()),
        },
        { text: i18n.cancel(), role: 'cancel' },
      ],
    });
    await sheet.present();
    await sheet.onDidDismiss();
    await revocation;
  }

  private async toast(message: string, duration = 2500): Promise<void> {
    const toast = await this.toastController.create({ message, duration, position: 'bottom' });
    await toast.present();
  }
}
