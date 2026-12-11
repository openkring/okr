import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import {
  IonButton, IonCard, IonCardContent, IonCardHeader, IonCardSubtitle, IonCardTitle, IonContent, IonIcon, IonLabel,
  IonSegment, IonSegmentButton, IonToolbar,
} from '@ionic/angular';

import { GroupModel } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, Header, Spinner } from '@okr/shared-ui';
import { newsletterScopeOf } from '@okr/shared-util-core';

import { NewsletterIssues } from './newsletter-issues';
import { NewsletterListsStore } from './newsletter.store';
import { NewsletterSubscriberList } from './newsletter-subscriber-list';

type DetailSegment = 'subscribers' | 'issues';

/**
 * One newsletter (spec 1.213 §5.3): name, description, owner, scope and admins, the reader's own
 * «Abonnieren» / «Abbestellen», and two segments — «Abonnenten» (managers only: the subscriber list with
 * Versand and import) and «Letzte Versände» (subscribers and managers).
 *
 * Route `newsletter/:newsletterKey`; the group view embeds it unchanged with `embedded` (no own header and
 * no own scroll area — the host supplies both).
 */
@Component({
  selector: 'okr-newsletter-detail',
  standalone: true,
  imports: [
    NgTemplateOutlet, SvgIconPipe,
    Header, Spinner, EmptyList, NewsletterSubscriberList, NewsletterIssues,
    IonContent, IonCard, IonCardHeader, IonCardTitle, IonCardSubtitle, IonCardContent, IonButton, IonIcon,
    IonToolbar, IonSegment, IonSegmentButton, IonLabel,
  ],
  providers: [NewsletterListsStore],
  styles: [`
    @media (width <= 600px) { ion-card { margin: 5px; } }
    .description { white-space: pre-line; }
    .actions { display: flex; flex-wrap: wrap; gap: 4px; padding: 0 8px 8px; }
  `],
  template: `
    <ng-template #body>
      @if (isLoading()) {
        <okr-spinner />
      } @else if (!newsletter()) {
        <okr-empty-list [message]="store.i18n.not_found()" />
      } @else {
        @let nl = newsletter()!;
        <ion-card>
          <ion-card-header>
            <ion-card-title>{{ nl.name }}</ion-card-title>
            @if (nl.parentName) {
              <ion-card-subtitle>{{ store.i18n.owner() }}: {{ nl.parentName }}</ion-card-subtitle>
            }
          </ion-card-header>
          <ion-card-content>
            @if (nl.subTitle) {
              <p class="description">{{ nl.subTitle }}</p>
            }
            <p>{{ store.i18n.scope_label() }}: {{ scopeLabel() }}</p>
            @if (adminNames()) {
              <p>{{ store.i18n.admins_title() }}: {{ adminNames() }}</p>
            }
            @if (isSubscribed()) {
              <p>{{ store.i18n.subscribed_note() }}</p>
            }
          </ion-card-content>
          <div class="actions">
            @if (isSubscribed()) {
              <ion-button size="small" fill="outline" [disabled]="busy()" (click)="unsubscribe(nl)">
                <ion-icon slot="start" src="{{ 'stop-circle' | svgIcon }}" />{{ store.i18n.leave() }}
              </ion-button>
            } @else if (isVisible()) {
              <ion-button size="small" fill="outline" [disabled]="busy()" (click)="subscribe(nl)">
                <ion-icon slot="start" src="{{ 'add-circle' | svgIcon }}" />{{ store.i18n.subscribe() }}
              </ion-button>
            }
            @if (isManager()) {
              <ion-button size="small" fill="outline" (click)="store.edit(nl)">
                <ion-icon slot="start" src="{{ 'edit' | svgIcon }}" />{{ store.i18n.edit() }}
              </ion-button>
            }
          </div>
        </ion-card>

        @if (isManager()) {
          <ion-toolbar>
            <ion-segment color="secondary" [value]="segment()" (ionChange)="onSegmentChanged($event)">
              <ion-segment-button value="subscribers">
                <ion-label>{{ store.i18n.subscribers() }}</ion-label>
              </ion-segment-button>
              <ion-segment-button value="issues">
                <ion-label>{{ store.i18n.issues() }}</ion-label>
              </ion-segment-button>
            </ion-segment>
          </ion-toolbar>
          @if (segment() === 'subscribers') {
            <okr-newsletter-subscriber-list [groupKey]="nl.okey" />
          } @else {
            <okr-newsletter-issues [newsletterKey]="nl.okey" />
          }
        } @else if (isSubscribed()) {
          <ion-toolbar color="light">
            <ion-label class="ion-padding-start">{{ store.i18n.issues() }}</ion-label>
          </ion-toolbar>
          <okr-newsletter-issues [newsletterKey]="nl.okey" />
        }
      }
    </ng-template>

    @if (embedded()) {
      <ng-container [ngTemplateOutlet]="body" />
    } @else {
      <okr-header [i18n]="{ title: title() }" />
      <ion-content>
        <ng-container [ngTemplateOutlet]="body" />
      </ion-content>
    }
  `,
})
export class NewsletterDetail {
  protected readonly store = inject(NewsletterListsStore);

  // inputs
  public readonly newsletterKey = input.required<string>();
  /** true inside the group view: no own header and no own ion-content */
  public readonly embedded = input(false);

  // state
  protected readonly busy = signal(false);

  // derived
  protected readonly isLoading = computed(() => this.store.isLoading() && !this.newsletter());
  protected readonly newsletter = computed<GroupModel | undefined>(() => this.store.newsletter(this.newsletterKey()));
  protected readonly title = computed(() => this.newsletter()?.name ?? this.store.i18n.list_title());
  protected readonly isSubscribed = computed(() => this.store.isSubscribed(this.newsletterKey()));
  protected readonly isManager = computed(() => this.store.isManaged(this.newsletterKey()));
  /** «Abonnieren» only for a newsletter the person may see: a manager of a group newsletter outside the group may not subscribe */
  protected readonly isVisible = computed(() => this.store.isVisible(this.newsletterKey()));
  protected readonly segment = linkedSignal<DetailSegment>(() => this.isManager() ? 'subscribers' : 'issues');
  protected readonly adminNames = computed(() => (this.newsletter()?.admins ?? [])
    .map((a) => `${a.name1 ?? ''} ${a.name2 ?? ''}`.trim()).filter((n) => n !== '').join(', '));
  protected readonly scopeLabel = computed(() => {
    const nl = this.newsletter();
    if (!nl) return '';
    switch (newsletterScopeOf(nl)) {
      case 'group': return this.store.i18n.scope_group();
      case 'public': return this.store.i18n.scope_public();
      default: return this.store.i18n.scope_tenant();
    }
  });

  protected onSegmentChanged($event: CustomEvent): void {
    const value = $event.detail.value as DetailSegment;
    if (value === 'subscribers' || value === 'issues') this.segment.set(value);
  }

  protected async subscribe(nl: GroupModel): Promise<void> {
    this.busy.set(true);
    try {
      await this.store.subscribe(nl.okey);
    } finally {
      this.busy.set(false);
    }
  }

  protected async unsubscribe(nl: GroupModel): Promise<void> {
    this.busy.set(true);
    try {
      await this.store.unsubscribe(nl);
    } finally {
      this.busy.set(false);
    }
  }
}
