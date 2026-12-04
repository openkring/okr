import { Component, computed, input, output } from '@angular/core';
import { IonButton, IonCard, IonCardContent, IonChip, IonIcon, IonLabel, IonNote } from '@ionic/angular';

import { UhuChannel, UhuHelperModel, UhuRatingModel } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { fill } from '@okr/shared-util-core';
import { getRatingSummary, monthLabel, UhuI18n } from '@okr/social-uhu-util';

/**
 * A helper's profile (spec 1.188 §14.2): intro, availability, channels, rating texts by month — never by day —
 * and «Anfrage senden». «Melden» on the profile and on each rating (§16). No compensation line in phase A.
 */
@Component({
  selector: 'okr-uhu-helper-profile',
  standalone: true,
  imports: [IonCard, IonCardContent, IonChip, IonButton, IonIcon, IonLabel, IonNote, SvgIconPipe],
  styles: [`
    :host { display: block; }
    ion-card { margin: 8px; }
    h2, h3 { margin: 0 0 4px; }
    p { margin: 4px 0; overflow-wrap: anywhere; white-space: pre-line; }
    .stars ion-icon { font-size: 16px; color: var(--ion-color-warning); }
    .rating { padding: 8px 0; border-bottom: 1px solid var(--ion-color-light-shade); }
    .month { color: var(--ion-color-medium); font-size: 0.8rem; margin-left: 8px; }
    .report { float: right; margin: -6px 0 0; }
  `],
  template: `
    <ion-card>
      <ion-card-content>
        <h2>{{ helper().displayName }}</h2>
        @if (helper().showClub && helper().homeTenantName) {
          <ion-note>{{ helper().homeTenantName }}</ion-note>
        }
        @if (partnerLabel(); as partner) {
          <div>
            <ion-chip color="tertiary">
              <ion-icon src="{{ 'handshake' | svgIcon }}" />
              <ion-label>{{ partner }}</ion-label>
            </ion-chip>
          </div>
        }
        @if (helper().isPaused) {
          <p><ion-note color="warning">{{ i18n().paused() }}</ion-note></p>
        }
        @if (helper().intro) {
          <p>{{ helper().intro }}</p>
        }
        @if (helper().availability) {
          <p><strong>{{ i18n().profile_availability() }}</strong> {{ helper().availability }}</p>
        }
        <div>
          @for (channel of channelNames(); track channel) {
            <ion-chip outline>{{ channel }}</ion-chip>
          }
        </div>
        @if (!helper().isPaused) {
          <ion-button (click)="request.emit()">
            <ion-icon slot="start" src="{{ 'send' | svgIcon }}" />
            <ion-label>{{ i18n().send_request() }}</ion-label>
          </ion-button>
        }
        <ion-button fill="clear" color="medium" (click)="report.emit()">
          <ion-icon slot="start" src="{{ 'flag' | svgIcon }}" />
          <ion-label>{{ i18n().action_report() }}</ion-label>
        </ion-button>
      </ion-card-content>
    </ion-card>

    <ion-card>
      <ion-card-content>
        <h3>{{ i18n().ratings_title() }}</h3>
        @if (!rating().visible) {
          <ion-note>{{ i18n().few_ratings() }}</ion-note>
        } @else {
          <p>{{ rating().average }} ({{ rating().count }})</p>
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
      </ion-card-content>
    </ion-card>
  `,
})
export class UhuHelperProfile {
  // inputs
  public readonly helper = input.required<UhuHelperModel>();
  public readonly ratings = input<UhuRatingModel[]>([]);
  public readonly i18n = input.required<UhuI18n>();

  // outputs
  public readonly request = output<void>();
  /** «Melden» of the profile (spec 1.188 §16) */
  public readonly report = output<void>();
  /** «Melden» of one rating: its okey */
  public readonly reportRating = output<string>();

  protected readonly starValues = [1, 2, 3, 4, 5];
  protected readonly rating = computed(() => getRatingSummary(this.helper()));
  /** «Partner: <name>» when the operator marked the helper (spec 1.188 Q6; legacy docs lack the field) */
  protected readonly partnerLabel = computed(() => {
    const h = this.helper();
    return (h.partnerKey ?? '') !== '' ? fill(this.i18n().helper_partner(), { name: h.partnerName ?? '' }) : '';
  });

  protected readonly channelNames = computed(() => {
    const i18n = this.i18n();
    const external = this.helper().externalChannelLabel;
    return this.helper().channels.map((c: UhuChannel) => {
      switch (c) {
        case 'chat': return i18n.channel_chat();
        case 'call': return i18n.channel_call();
        case 'email': return i18n.channel_email();
        default: return external ? `${i18n.channel_external()}: ${external}` : i18n.channel_external();
      }
    });
  });

  /** newest month first; the rating carries no day, the label shows month and year only */
  protected readonly ratingList = computed(() =>
    [...this.ratings()]
      .filter((r) => !r.isArchived)
      .sort((a, b) => b.month.localeCompare(a.month))
      .map((r) => ({ okey: r.okey, stars: r.stars, text: r.text, monthLabel: monthLabel(r.month) })));
}
