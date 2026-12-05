import { Component, computed, inject, signal } from '@angular/core';
import {
  AlertController, IonButton, IonButtons, IonCard, IonCardContent, IonChip, IonContent, IonHeader, IonIcon, IonItem, IonLabel, IonList,
  IonListHeader, IonMenuButton, IonNote, IonSegment, IonSegmentButton, IonTitle, IonToolbar,
} from '@ionic/angular';

import { UhuHelperModel, UhuLibraryEntryModel } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, Spinner } from '@okr/shared-ui';
import { confirm, notify } from '@okr/shared-util-angular';
import { fill } from '@okr/shared-util-core';
import { UhuModeratorView } from '@okr/social-uhu-data-access';
import { UhuLibraryEntryView, UhuRejectModal } from '@okr/social-uhu-ui';

import { UhuModerationList } from './uhu-moderation-list';
import { UhuStore } from './uhu.store';

export type UhuModerationSegment = 'reports' | 'review' | 'moderation';

/**
 * UHU moderation — route `private/uhu/moderation` (spec 1.188 §16, owner decisions Q4–Q6). For moderators
 * (`isModerator`: the operator or a user with `roles.uhuModerator`); anybody else sees `moderation_only_operator`.
 * The page does not follow the UHU block toggle of the moderator's own tenant: the queues are cross-club.
 *
 * Segments:
 * - «Meldungen»: the open reports (`UhuModerationList`), «Ausblenden» / «Verwerfen».
 * - «Zur Prüfung»: entries submitted for review; «Freigeben» publishes, «Zurückgeben» returns the entry as draft with
 *   a note (`UhuRejectModal`). A moderator's own entries show no buttons (only the operator reviews their own).
 * - «Moderation» (operator only): the moderators of every club (add from the 1LS helpers, remove), and the partner mark
 *   of a helper. The operator moderates implicitly and is never in that list; the segment says so.
 */
@Component({
  selector: 'okr-uhu-moderation-page',
  standalone: true,
  imports: [
    Spinner, EmptyList, UhuModerationList, UhuLibraryEntryView, SvgIconPipe,
    IonHeader, IonToolbar, IonButtons, IonMenuButton, IonTitle, IonContent, IonSegment, IonSegmentButton, IonLabel, IonList, IonListHeader,
    IonItem, IonNote, IonButton, IonIcon, IonCard, IonCardContent, IonChip,
  ],
  providers: [UhuStore],
  styles: [`
    .hint { display: block; padding: 8px 16px; }
    .entry-actions { display: flex; flex-wrap: wrap; gap: 8px; }
    .meta { color: var(--ion-color-medium); font-size: 0.85rem; }
    ion-card { margin: 8px; }
  `],
  template: `
    <ion-header>
      <ion-toolbar color="secondary">
        <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
        <ion-title>{{ store.i18n.moderation_page_title() }}</ion-title>
      </ion-toolbar>
      @if (store.isModerator()) {
        <ion-toolbar>
          <ion-segment [value]="segment()" (ionChange)="onSegmentChange($event.detail.value)">
            <ion-segment-button value="reports">
              <ion-label>{{ store.i18n.moderation_reports() }} ({{ store.openReports().length }})</ion-label>
            </ion-segment-button>
            <ion-segment-button value="review">
              <ion-label>{{ store.i18n.moderation_review_queue() }} ({{ store.reviewQueue().length }})</ion-label>
            </ion-segment-button>
            @if (store.isOperator()) {
              <ion-segment-button value="moderation"><ion-label>{{ store.i18n.moderation_moderators() }}</ion-label></ion-segment-button>
            }
          </ion-segment>
        </ion-toolbar>
      }
    </ion-header>
    <ion-content>
      @if (!store.isModerator()) {
        <okr-empty-list [message]="store.i18n.moderation_only_operator()" />
      } @else {
        @switch (segment()) {
          @case ('reports') {
            <okr-uhu-moderation-list />
          }
          @case ('review') {
            @if (store.reviewQueueResource.isLoading() && store.reviewQueueResource.value() === undefined) {
              <okr-spinner />
            } @else if (store.reviewQueue().length === 0) {
              <okr-empty-list [message]="store.i18n.moderation_review_empty()" />
            } @else {
              @for (entry of store.reviewQueue(); track entry.okey) {
                <okr-uhu-library-entry-view [entry]="entry" [i18n]="store.i18n" [topicLabels]="store.topicLabelMap()" />
                @if (canReview(entry)) {
                  <ion-card>
                    <ion-card-content class="entry-actions">
                      <ion-button (click)="store.approve(entry)">
                        <ion-icon slot="start" src="{{ 'checkmark' | svgIcon }}" />
                        <ion-label>{{ store.i18n.moderation_approve() }}</ion-label>
                      </ion-button>
                      <ion-button fill="outline" color="warning" (click)="reject(entry)">
                        <ion-icon slot="start" src="{{ 'undo' | svgIcon }}" />
                        <ion-label>{{ store.i18n.moderation_reject() }}</ion-label>
                      </ion-button>
                    </ion-card-content>
                  </ion-card>
                }
              }
            }
          }
          @case ('moderation') {
            @if (store.isOperator()) {
              <ion-note class="hint">{{ store.i18n.moderation_operator_note() }}</ion-note>
              <ion-list lines="inset">
                <ion-list-header>
                  <ion-label>{{ store.i18n.moderation_moderators() }}</ion-label>
                  <ion-button (click)="addModerator()">
                    <ion-icon slot="start" src="{{ 'person-add' | svgIcon }}" />
                    {{ store.i18n.moderation_add_moderator() }}
                  </ion-button>
                </ion-list-header>
                @if (store.moderatorsResource.isLoading() && store.moderatorsResource.value() === undefined) {
                  <okr-spinner />
                } @else if (store.moderators().length === 0) {
                  <ion-item><ion-label class="ion-text-wrap">{{ store.i18n.moderation_moderators_empty() }}</ion-label></ion-item>
                } @else {
                  @for (moderator of store.moderators(); track moderator.personKey) {
                    <ion-item>
                      <ion-label>
                        <h3>{{ moderator.name || moderator.personKey }}</h3>
                        <p class="meta">{{ moderator.tenantId }}</p>
                      </ion-label>
                      <ion-button slot="end" fill="clear" color="danger" (click)="removeModerator(moderator)">
                        <ion-icon slot="start" src="{{ 'person-remove' | svgIcon }}" />
                        {{ store.i18n.moderation_remove_moderator() }}
                      </ion-button>
                    </ion-item>
                  }
                }
              </ion-list>

              <ion-list lines="inset">
                <ion-list-header><ion-label>{{ store.i18n.moderation_partners() }}</ion-label></ion-list-header>
                <ion-note class="hint">{{ store.i18n.moderation_partners_hint() }}</ion-note>
                @if (store.operatorHelpersResource.isLoading() && store.operatorHelpersResource.value() === undefined) {
                  <okr-spinner />
                } @else if (store.operatorHelpers().length === 0) {
                  <ion-item><ion-label>{{ store.i18n.moderation_no_candidates() }}</ion-label></ion-item>
                } @else {
                  @for (helper of store.operatorHelpers(); track helper.okey) {
                    <ion-item button [detail]="false" (click)="setPartner(helper)">
                      <ion-label>
                        <h3>{{ helper.displayName }}</h3>
                        @if (helper.homeTenantName) { <p class="meta">{{ helper.homeTenantName }}</p> }
                        @if (helper.isPaused) { <p class="meta">{{ store.i18n.paused() }}</p> }
                      </ion-label>
                      @if (helper.partnerKey) {
                        <ion-chip slot="end" color="tertiary">{{ partnerLabel(helper) }}</ion-chip>
                      }
                    </ion-item>
                  }
                }
              </ion-list>
            }
          }
        }
      }
    </ion-content>
  `,
})
export class UhuModerationPage {
  protected readonly store = inject(UhuStore);
  private readonly alertController = inject(AlertController);

  private readonly selectedSegment = signal<UhuModerationSegment>('reports');
  /** «Moderation» is the operator's alone; anybody else falls back to the reports */
  protected readonly segment = computed<UhuModerationSegment>(() =>
    this.selectedSegment() === 'moderation' && !this.store.isOperator() ? 'reports' : this.selectedSegment());

  protected onSegmentChange(value: string | number | undefined): void {
    if (value === 'reports' || value === 'review' || value === 'moderation') this.selectedSegment.set(value);
  }

  protected partnerLabel(helper: UhuHelperModel): string {
    return fill(this.store.i18n.helper_partner(), { name: helper.partnerName ?? '' });
  }

  /** A volunteer moderator does not review their own entry (the callable refuses it); the operator may. */
  protected canReview(entry: UhuLibraryEntryModel): boolean {
    return this.store.isOperator() || entry.authorPersonKey !== this.store.personKey();
  }

  /** «Zurückgeben»: the note modal, then the review callable (the entry goes back to its author as draft). */
  protected async reject(entry: UhuLibraryEntryModel): Promise<void> {
    const modal = await this.store.modalController.create({ component: UhuRejectModal, componentProps: { entryTitle: entry.title } });
    await modal.present();
    const { data, role } = await modal.onWillDismiss<string>();
    if (role !== 'confirm' || !data) return;
    await this.store.reject(entry, data);
  }

  /** Picks a 1LS helper who is not yet a moderator (a single choice: a radio alert) and grants the role. */
  protected async addModerator(): Promise<void> {
    const i18n = this.store.i18n;
    const current = new Set(this.store.moderators().map((m) => m.personKey));
    const candidates = this.store.operatorHelpers().filter((h) => h.personKey && !current.has(h.personKey));
    if (candidates.length === 0) {
      await notify(this.alertController, i18n.moderation_add_moderator(), i18n.moderation_no_candidates(), i18n.ok());
      return;
    }
    const alert = await this.alertController.create({
      header: i18n.moderation_pick_moderator(),
      inputs: candidates.map((h, index) => ({
        type: 'radio' as const,
        label: [h.displayName, h.homeTenantName ? `(${h.homeTenantName})` : '', h.isPaused ? `· ${i18n.paused()}` : ''].filter(Boolean).join(' '),
        value: h.personKey,
        checked: index === 0,
      })),
      buttons: [{ text: i18n.cancel(), role: 'cancel' }, { text: i18n.moderation_add_moderator(), role: 'confirm' }],
    });
    await alert.present();
    const { data, role } = await alert.onWillDismiss<{ values?: string }>();
    const personKey = data?.values;
    if (role !== 'confirm' || !personKey) return;
    await this.store.addModerator({ personKey });
  }

  protected async removeModerator(moderator: UhuModeratorView): Promise<void> {
    const i18n = this.store.i18n;
    const message = fill(i18n.moderation_remove_confirm(), { name: moderator.name || moderator.personKey });
    if (!(await confirm(this.alertController, message, i18n.moderation_remove_moderator(), i18n.cancel(), true))) return;
    await this.store.removeModerator(moderator);
  }

  /**
   * The partner mark of a helper, picked from the active partners (a single choice: a radio alert, as the moderator
   * picker). «Keine Partnermarkierung» clears it. No client can read the cross-tenant partner list, so `listUhuPartners`
   * reads it; a current partner that is no longer active stays in the list, checked, until another is chosen.
   */
  protected async setPartner(helper: UhuHelperModel): Promise<void> {
    const i18n = this.store.i18n;
    const partners = await this.store.listPartners();
    if (partners === undefined) return;
    const current = helper.partnerKey ?? '';
    if (partners.length === 0 && !current) {
      await notify(this.alertController, i18n.moderation_pick_partner(), i18n.moderation_no_active_partners(), i18n.ok());
      return;
    }
    const options = partners.some((p) => p.partnerKey === current) || !current
      ? partners
      : [...partners, { partnerKey: current, name: helper.partnerName || current }];
    const alert = await this.alertController.create({
      header: i18n.moderation_pick_partner(),
      inputs: [
        { type: 'radio' as const, label: i18n.moderation_no_partner(), value: '', checked: current === '' },
        ...options.map((p) => ({ type: 'radio' as const, label: p.name || p.partnerKey, value: p.partnerKey, checked: p.partnerKey === current })),
      ],
      buttons: [{ text: i18n.cancel(), role: 'cancel' }, { text: i18n.ok(), role: 'confirm' }],
    });
    await alert.present();
    const { data, role } = await alert.onWillDismiss<{ values?: string }>();
    const partnerKey = data?.values;
    if (role !== 'confirm' || partnerKey === undefined || partnerKey === current) return;
    await this.store.setPartner(helper, partnerKey);
  }
}
