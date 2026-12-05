import { Component, computed, input, output, signal } from '@angular/core';
import { Browser } from '@capacitor/browser';
import { IonButton, IonChip, IonIcon, IonNote } from '@ionic/angular';

import { parseVideoSource, VIMEO_EMBED_BASE, videoSourceLink, YOUTUBE_EMBED_BASE } from '@okr/content-document-util';
import { UhuLibraryEntryModel, UhuRatingModel } from '@okr/shared-models';
import { SafePipe, SvgIconPipe } from '@okr/shared-pipes';
import type { UhuSignedVideo } from '@okr/social-uhu-data-access';
import { RichTextView } from '@okr/shared-ui-editor';
import { isNativePlatform } from '@okr/shared-util-angular';
import { fill, getSafeEmbedUrl } from '@okr/shared-util-core';
import { monthLabel, UhuI18n } from '@okr/social-uhu-util';

/**
 * Reading one library entry (spec 1.188 §10). The guide body goes only through `okr-rich-text-view` (Angular's
 * sanitising `[innerHTML]`, never a sanitiser bypass). A video loads only after a click (1.183 §12, the
 * `okr-news-video-view` pattern): before that no request reaches YouTube or Vimeo. The player URL is built from the id
 * `parseVideoSource` recognised, never from the stored link, and checked against the embed allowlist. On a native shell
 * the embed is refused by the platform, so the click opens the video in the in-app browser instead.
 *
 * Thanks count and average (the caller passes it only from the third rating, `entryAverage`, as on the list card),
 * and below the content the published ratings by month — never by day — with «Melden» on each, as a helper's profile
 * shows them (phase A, spec §14.2, §16).
 */
@Component({
  selector: 'okr-uhu-library-entry-view',
  standalone: true,
  imports: [RichTextView, IonButton, IonChip, IonIcon, IonNote, SvgIconPipe, SafePipe],
  styles: [`
    :host { display: block; padding: 16px; }
    h2 { margin: 0 0 4px; font-size: 1.2rem; overflow-wrap: anywhere; }
    .sub { color: var(--ion-color-medium); font-size: 0.85rem; display: flex; flex-wrap: wrap; gap: 4px 12px; }
    .stale { display: block; margin: 8px 0; color: var(--ion-color-warning-shade); }
    .summary { margin: 12px 0; white-space: pre-line; overflow-wrap: anywhere; }
    .chips { display: flex; flex-wrap: wrap; margin-bottom: 8px; }
    .player { position: relative; aspect-ratio: 16 / 9; width: 100%; background: #000; margin: 8px 0; }
    video { position: absolute; inset: 0; width: 100%; height: 100%; background: #000; }
    iframe { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; }
    .load { position: absolute; inset: 0; width: 100%; height: 100%; padding: 16px; border: 0; background: #000; color: #fff;
      cursor: pointer; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px; }
    .play { display: flex; align-items: center; justify-content: center; width: 64px; height: 64px; border-radius: 50%;
      background: rgba(255, 255, 255, 0.2); font-size: 32px; }
    .notice { font-size: 0.85rem; max-width: 420px; text-align: center; }
    .stars { display: inline-flex; align-items: center; gap: 2px; }
    .stars ion-icon { font-size: 14px; color: var(--ion-color-warning); }
    .ratings { margin-top: 24px; }
    .ratings h3 { margin: 0 0 4px; font-size: 1rem; }
    .rating { padding: 8px 0; border-bottom: 1px solid var(--ion-color-light-shade); }
    .rating p { margin: 4px 0; overflow-wrap: anywhere; white-space: pre-line; }
    .month { color: var(--ion-color-medium); font-size: 0.8rem; margin-left: 8px; }
    .report { float: right; margin: -6px 0 0; }
  `],
  template: `
    <h2>{{ entry().title }}</h2>
    <div class="sub">
      <span>{{ kindLabel() }}</span>
      <span>{{ languageLabel() }}</span>
      @if (entry().authorName) {
        <span>{{ byLabel() }}</span>
      }
      @if (entry().kringVersion) {
        <span>{{ versionLabel() }}</span>
      }
      @if (entry().thanksCount > 0) {
        <span>{{ entry().thanksCount }} {{ i18n().thanks_received() }}</span>
      }
      @if (average() !== undefined) {
        <span class="stars">
          @for (n of starValues; track n) {
            <ion-icon src="{{ (n <= roundedAverage() ? 'star' : 'star-outline') | svgIcon }}" />
          }
          {{ avgText() }} ({{ entry().ratingCount }})
        </span>
      }
    </div>
    @if (isStale()) {
      <ion-note class="stale">{{ i18n().entry_stale() }} — {{ i18n().entry_stale_hint() }}</ion-note>
    }
    @if (entry().summary) {
      <p class="summary">{{ entry().summary }}</p>
    }
    @if (topicNames().length > 0) {
      <div class="chips">
        @for (topic of topicNames(); track topic) {
          <ion-chip>{{ topic }}</ion-chip>
        }
      </div>
    }
    @if (entry().kind === 'video' && entry().videoDocumentKey) {
      <div class="player">
        @if (uploadedVideo(); as video) {
          <video controls preload="none" playsinline [poster]="video.posterUrl" [src]="video.url" [attr.aria-label]="entry().title"></video>
        } @else if (videoFailed()) {
          <div class="load"><span class="notice">{{ i18n().entry_video_unavailable() }}</span></div>
        } @else {
          <button type="button" class="load" [disabled]="videoLoading()" [attr.aria-label]="i18n().entry_video_play()" (click)="loadVideo.emit()">
            <span class="play"><ion-icon src="{{ 'play' | svgIcon }}" /></span>
            <span>{{ i18n().entry_video_play() }}</span>
          </button>
        }
      </div>
    } @else if (entry().kind === 'video') {
      @if (embedUrl(); as src) {
        <div class="player">
          @if (playing()) {
            <iframe [src]="src | safe" [title]="entry().title" allowfullscreen
              allow="fullscreen; picture-in-picture; encrypted-media"
              referrerpolicy="strict-origin-when-cross-origin"
              sandbox="allow-scripts allow-same-origin allow-presentation"></iframe>
          } @else {
            <button type="button" class="load" [attr.aria-label]="i18n().entry_video_play()" (click)="play()">
              <span class="play"><ion-icon src="{{ 'play' | svgIcon }}" /></span>
              <span>{{ i18n().entry_video_play() }}</span>
              <span class="notice">{{ i18n().entry_video_notice() }}</span>
            </button>
          }
        </div>
        @if (watchUrl(); as url) {
          @if (isNative) {
            <ion-button fill="outline" size="small" (click)="openWatchUrl()">
              {{ i18n().entry_video_open() }}
              <ion-icon slot="end" src="{{ 'arrow-forward' | svgIcon }}" />
            </ion-button>
          } @else {
            <ion-button fill="outline" size="small" [href]="url" target="_blank" rel="noopener noreferrer">
              {{ i18n().entry_video_open() }}
              <ion-icon slot="end" src="{{ 'arrow-forward' | svgIcon }}" />
            </ion-button>
          }
        }
      }
    } @else {
      <okr-rich-text-view [value]="entry().body" />
    }
    @if (entry().state === 'published') {
      <div class="ratings">
        <h3>{{ i18n().ratings_title() }}</h3>
        @if (average() === undefined) {
          <ion-note>{{ i18n().few_ratings() }}</ion-note>
        } @else {
          @for (r of ratingList(); track r.okey) {
            <div class="rating">
              <span class="stars">
                @for (n of starValues; track n) {
                  <ion-icon src="{{ (n <= r.stars ? 'star' : 'star-outline') | svgIcon }}" />
                }
              </span>
              <span class="month">{{ r.monthLabel }}</span>
              <ion-button class="report" fill="clear" size="small" color="medium" (click)="reportRating.emit(r.okey)"
                [attr.aria-label]="i18n().action_report()">
                <ion-icon slot="icon-only" src="{{ 'flag' | svgIcon }}" />
              </ion-button>
              @if (r.text) {
                <p>{{ r.text }}</p>
              }
            </div>
          }
        }
      </div>
    }
  `,
})
export class UhuLibraryEntryView {
  // inputs
  public readonly entry = input.required<UhuLibraryEntryModel>();
  public readonly i18n = input.required<UhuI18n>();
  /** topic key -> label; a key without label shows the key */
  public readonly topicLabels = input<Record<string, string>>({});
  public readonly isStale = input(false);
  /** the average rating, or undefined below three ratings (`entryAverage`) */
  public readonly average = input<number | undefined>(undefined);
  /** the entry's published ratings */
  public readonly ratings = input<UhuRatingModel[]>([]);

  /** the signed playback of an uploaded video; set only after the reader tapped play */
  public readonly uploadedVideo = input<UhuSignedVideo | undefined>();
  public readonly videoLoading = input(false);
  /** the page reports that signing failed */
  public readonly videoFailed = input(false);

  // outputs
  /** the reader tapped play on an uploaded video: the page signs it */
  public readonly loadVideo = output<void>();
  /** «Melden» of one rating: its okey */
  public readonly reportRating = output<string>();

  protected readonly starValues = [1, 2, 3, 4, 5];
  protected readonly roundedAverage = computed(() => Math.round(this.average() ?? 0));
  protected readonly avgText = computed(() => (this.average() ?? 0).toFixed(1));
  /** newest month first; the rating carries no day, the label shows month and year only */
  protected readonly ratingList = computed(() =>
    [...this.ratings()]
      .filter((r) => !r.isArchived)
      .sort((a, b) => b.month.localeCompare(a.month))
      .map((r) => ({ okey: r.okey, stars: r.stars, text: r.text, monthLabel: monthLabel(r.month) })));

  /** Native shells refuse many embeds (e.g. YouTube error 153) without any event, so the click opens the browser there. */
  protected readonly isNative = isNativePlatform();
  /** no embed until the reader asks for it */
  protected readonly playing = signal(false);

  /** YouTube or Vimeo only; an album key or anything unrecognised plays nothing */
  private readonly source = computed(() => {
    const source = parseVideoSource(this.entry().videoUrl);
    return source?.kind === 'youtube' || source?.kind === 'vimeo' ? source : undefined;
  });

  /** the player URL, built from the recognised id and checked against the embed allowlist; '' = none */
  protected readonly embedUrl = computed(() => {
    const source = this.source();
    if (!source) return '';
    const base = source.kind === 'vimeo' ? VIMEO_EMBED_BASE : YOUTUBE_EMBED_BASE;
    return getSafeEmbedUrl(base + source.id) ?? '';
  });

  /** built from the recognised id, never from the stored text */
  protected readonly watchUrl = computed(() => videoSourceLink(this.source()));

  protected readonly kindLabel = computed(() => (this.entry().kind === 'video' ? this.i18n().entry_kind_video() : this.i18n().entry_kind_guide()));
  protected readonly languageLabel = computed(() => {
    const i18n = this.i18n();
    const names: Record<string, string> = { de: i18n.language_de(), fr: i18n.language_fr(), it: i18n.language_it(), en: i18n.language_en(), es: i18n.language_es() };
    return names[this.entry().language] ?? this.entry().language;
  });
  protected readonly byLabel = computed(() => fill(this.i18n().entry_by(), { name: this.entry().authorName }));
  protected readonly versionLabel = computed(() => fill(this.i18n().entry_version(), { version: this.entry().kringVersion }));
  protected readonly topicNames = computed(() => this.entry().topicKeys.map((k) => this.topicLabels()[k] ?? k));

  protected play(): void {
    if (this.isNative) this.openWatchUrl();
    else this.playing.set(true);
  }

  /** Native only: WKWebView ignores `target="_blank"`; the in-app browser plays YouTube and Vimeo normally. */
  protected openWatchUrl(): void {
    const url = this.watchUrl();
    if (url) void Browser.open({ url });
  }
}
