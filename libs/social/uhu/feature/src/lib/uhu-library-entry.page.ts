import { Component, computed, inject, input, linkedSignal, resource } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { of } from 'rxjs';
import {
  IonBackButton, IonButton, IonButtons, IonCard, IonCardContent, IonContent, IonHeader, IonIcon, IonLabel, IonNote, IonTitle, IonToolbar,
} from '@ionic/angular';

import { UhuLibraryEntryModel, UhuRatingModel } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, Spinner } from '@okr/shared-ui';
import { resourceParams } from '@okr/shared-util-angular';
import { UhuLibraryEntryView } from '@okr/social-uhu-ui';
import { uhuEntryStatus, uhuEntryStatusLabel, UhuSignedVideo } from '@okr/social-uhu-util';

import { UHU_LIBRARY_URL, UhuLibraryStore } from './uhu-library.store';

/**
 * One library entry — route `uhu/library/:key` (spec 1.188 §10): the entry view and its actions. A reader of a
 * published entry may say thanks and rate it once each, and report it; the author edits («Bearbeiten», not while
 * moderation hides it), submits a draft for review («Zur Prüfung einreichen»; a moderator publishes it) and removes it
 * («Entfernen» archives it, no hard delete; a failed removal stays on the page). The author sees «Wird geprüft», or
 * «Zurückgegeben» with the moderator's note.
 * Thanks, average and the published ratings show as on the list card and a helper's profile.
 * An uploaded video is signed only when the reader taps play (click-to-load); a failed sign keeps the play button.
 * Where the club switched UHU off, the page opens only the author's own entries (to remove them); editing, ratings and
 * every other entry stay closed.
 */
@Component({
  selector: 'okr-uhu-library-entry-page',
  standalone: true,
  imports: [
    Spinner, EmptyList, UhuLibraryEntryView, SvgIconPipe,
    IonHeader, IonToolbar, IonButtons, IonBackButton, IonTitle, IonContent, IonCard, IonCardContent, IonButton, IonIcon, IonLabel, IonNote,
  ],
  providers: [UhuLibraryStore],
  styles: [`
    ion-card { margin: 8px; }
    .actions { display: flex; flex-wrap: wrap; gap: 8px; }
    .state { display: block; padding: 8px 16px 0; }
    .state-text { display: block; margin-top: 2px; white-space: pre-line; overflow-wrap: anywhere; }
    .note { font-style: italic; }
  `],
  template: `
    <ion-header>
      <ion-toolbar color="secondary">
        <ion-buttons slot="start"><ion-back-button [defaultHref]="listUrl" /></ion-buttons>
        <ion-title>{{ store.i18n.entry_list_title() }}</ion-title>
      </ion-toolbar>
    </ion-header>
    <ion-content>
      @if ((entryResource.isLoading() && !entry()) || ownOnlyPending()) {
        <okr-spinner />
      } @else if (!store.enabled() && !entry()) {
        <okr-empty-list [message]="store.i18n.not_enabled()" />
      } @else if (entry(); as entry) {
        @if (isAuthor() && entry.state !== 'published') {
          <ion-note class="state" [color]="status() === 'rejected' ? 'warning' : undefined">
            <strong>{{ stateLabel() }}</strong>
            @if (status() === 'review') {
              <span class="state-text">{{ store.i18n.entry_in_review_hint() }}</span>
            } @else if (status() === 'rejected') {
              <span class="state-text">{{ store.i18n.entry_rejected_hint() }}</span>
              <span class="state-text note">{{ entry.reviewNote }}</span>
            }
          </ion-note>
        }
        <okr-uhu-library-entry-view [entry]="entry" [i18n]="store.i18n" [topicLabels]="store.topicLabelMap()" [isStale]="store.isStale(entry)"
          [average]="store.average(entry)" [ratings]="ratings()" (reportRating)="store.reportRating($event)"
          [uploadedVideo]="signedVideo()" [videoLoading]="videoLoading()" [videoFailed]="videoFailed()" (loadVideo)="loadVideo(entry)" />
        <ion-card>
          <ion-card-content class="actions">
            @if (isAuthor()) {
              @if (store.canEdit(entry)) {
                <ion-button (click)="store.edit(entry)">
                  <ion-icon slot="start" src="{{ 'edit' | svgIcon }}" />
                  <ion-label>{{ store.i18n.action_edit() }}</ion-label>
                </ion-button>
                @if (entry.state === 'draft') {
                  <ion-button fill="outline" (click)="store.submit(entry)">
                    <ion-icon slot="start" src="{{ 'send' | svgIcon }}" />
                    <ion-label>{{ store.i18n.entry_submit() }}</ion-label>
                  </ion-button>
                }
              }
              <ion-button fill="outline" color="danger" (click)="archive()">
                <ion-icon slot="start" src="{{ 'trash' | svgIcon }}" />
                <ion-label>{{ store.i18n.action_archive() }}</ion-label>
              </ion-button>
            } @else if (entry.state === 'published') {
              @if (!readerState()?.isThanked) {
                <ion-button (click)="store.thank(entry)">
                  <ion-icon slot="start" src="{{ 'heart' | svgIcon }}" />
                  <ion-label>{{ store.i18n.action_thank() }}</ion-label>
                </ion-button>
              }
              @if (!readerState()?.isRated) {
                <ion-button fill="outline" (click)="store.rate(entry)">
                  <ion-icon slot="start" src="{{ 'star' | svgIcon }}" />
                  <ion-label>{{ store.i18n.action_rate() }}</ion-label>
                </ion-button>
              }
              <ion-button fill="clear" (click)="store.report(entry)">
                <ion-icon slot="start" src="{{ 'flag' | svgIcon }}" />
                <ion-label>{{ store.i18n.action_report() }}</ion-label>
              </ion-button>
            }
          </ion-card-content>
        </ion-card>
      } @else {
        <okr-empty-list [message]="store.i18n.entry_missing()" />
      }
    </ion-content>
  `,
})
export class UhuLibraryEntryPage {
  protected readonly store = inject(UhuLibraryStore);
  protected readonly listUrl = UHU_LIBRARY_URL;

  /** route param (withComponentInputBinding) */
  public readonly key = input<string>();

  protected readonly entryResource = rxResource({
    params: resourceParams(() => ({ key: this.readableKey() })),
    stream: ({ params }) => (params.key ? this.store.readEntry(params.key) : of(undefined)),
  });
  /**
   * The key to read. Where the club switched UHU off the rules let the author read only own entries, so the page
   * asks only for a key among them (another entry would be a denied read); with UHU on, any key.
   */
  private readonly ownKeys = computed(() => new Set(this.store.mine().map((e) => e.okey)));
  private readonly readableKey = computed(() => {
    const key = this.key();
    if (this.store.enabled()) return key;
    return key && this.ownKeys().has(key) ? key : undefined;
  });
  /** UHU off: the own entries are still loading, so whether the key is one of them is not known yet */
  protected readonly ownOnlyPending = computed(() => !this.store.enabled() && this.store.mineResource.isLoading()
    && this.store.mineResource.value() === undefined);
  /** a removed entry is gone for everybody, the author included */
  protected readonly entry = computed(() => {
    const entry = this.entryResource.value();
    return entry && entry.isArchived !== true ? entry : undefined;
  });
  protected readonly isAuthor = computed(() => this.store.isAuthor(this.entry()));

  /** the published ratings, only for a published entry (no rating exists before) */
  private readonly ratingsResource = rxResource({
    params: resourceParams(() => {
      const entry = this.entry();
      // published ratings are readable only where UHU is on (uhuReaderOk)
      return { key: entry && entry.state === 'published' && this.store.enabled() ? entry.okey : undefined };
    }),
    stream: ({ params }) => (params.key ? this.store.ratingsFor(params.key) : of([] as UhuRatingModel[])),
  });
  protected readonly ratings = computed(() => this.ratingsResource.value() ?? []);

  /** what the reader already did; asked only for someone else's published entry */
  private readonly readerStateResource = resource({
    params: () => {
      const entry = this.entry();
      return entry && entry.state === 'published' && !this.isAuthor() ? { entry } : undefined;
    },
    loader: ({ params }) => this.store.loadReaderState(params.entry),
  });
  /** the store's copy follows a thanks or rating given on this page */
  protected readonly readerState = computed(() => {
    const entry = this.entry();
    return entry ? (this.store.readerStates()[entry.okey] ?? this.readerStateResource.value()) : undefined;
  });

  /**
   * which video the player state belongs to: entry key + stored path. A string, so a re-emitted snapshot of the same
   * entry (thanks, ratings) does not reset the player; only another entry or another video does.
   */
  private readonly videoIdentity = computed(() => {
    const entry = this.entry();
    return entry ? `${entry.okey}|${entry.videoDocumentKey ?? ''}` : '';
  });
  /** the signed playback of the uploaded video; dropped when the entry or its video changes */
  protected readonly signedVideo = linkedSignal<string, UhuSignedVideo | undefined>({
    source: this.videoIdentity,
    computation: () => undefined,
  });
  protected readonly videoLoading = linkedSignal<string, boolean>({
    source: this.videoIdentity,
    computation: () => false,
  });
  protected readonly videoFailed = linkedSignal<string, boolean>({
    source: this.videoIdentity,
    computation: () => false,
  });

  protected readonly stateLabel = computed(() => {
    const entry = this.entry();
    return entry ? uhuEntryStatusLabel(this.store.i18n, entry) : '';
  });
  /** what the author sees beside the label: «Wird geprüft» or «Zurückgegeben» with the moderator's note */
  protected readonly status = computed(() => {
    const entry = this.entry();
    return entry ? uhuEntryStatus(entry) : 'draft';
  });

  /** The reader tapped play: sign the uploaded video now; a failure shows the notice and leaves play for a retry. */
  protected async loadVideo(entry: UhuLibraryEntryModel): Promise<void> {
    if (this.videoLoading()) return;
    const identity = this.videoIdentity();
    this.videoLoading.set(true);
    this.videoFailed.set(false);
    const video = await this.store.signVideo(entry);
    // the entry or its video changed while signing: that answer belongs to the old video, and the state was reset
    if (this.videoIdentity() !== identity) return;
    this.signedVideo.set(video);
    this.videoFailed.set(!video);
    this.videoLoading.set(false);
  }

  protected async archive(): Promise<void> {
    const entry = this.entry();
    if (!entry) return;
    if (await this.store.archive(entry)) await this.store.router.navigateByUrl(this.listUrl);
  }
}
