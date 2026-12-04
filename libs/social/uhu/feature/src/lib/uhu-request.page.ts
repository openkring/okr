import { Component, computed, inject, input, resource } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { of } from 'rxjs';
import {
  IonBackButton, IonButton, IonButtons, IonCard, IonCardContent, IonChip, IonContent, IonHeader, IonIcon, IonLabel, IonNote, IonTitle, IonToolbar,
} from '@ionic/angular';

import { UhuChannel } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, Spinner } from '@okr/shared-ui';
import { UhuHelperCard } from '@okr/social-uhu-ui';

import { UhuRowAction, UhuStore, uhuActionLabel, uhuStateLabel } from './uhu.store';

/**
 * Request detail — route `uhu/requests/:key` (spec 1.188 §14.5): title, topic, description, state, the other
 * person, the channels (chat, the contact details once given) and, after `done`, the thanks and rating area.
 * «Anrufen» shows while the request is accepted; the call reminder comes before the call starts.
 */
@Component({
  selector: 'okr-uhu-request-page',
  standalone: true,
  imports: [
    Spinner, EmptyList, UhuHelperCard, SvgIconPipe,
    IonHeader, IonToolbar, IonButtons, IonBackButton, IonTitle, IonContent, IonCard, IonCardContent, IonChip, IonButton, IonIcon, IonLabel, IonNote,
  ],
  providers: [UhuStore],
  styles: [`
    ion-card { margin: 8px; }
    h2 { margin: 0 0 4px; }
    p { margin: 4px 0; overflow-wrap: anywhere; white-space: pre-line; }
    .actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
  `],
  template: `
    <ion-header>
      <ion-toolbar color="secondary">
        <ion-buttons slot="start"><ion-back-button defaultHref="/private/uhu/requests" /></ion-buttons>
        <ion-title>{{ store.i18n.request_title() }}</ion-title>
      </ion-toolbar>
    </ion-header>
    <ion-content>
      @if (!store.enabled()) {
        <okr-empty-list [message]="store.i18n.not_enabled()" />
      } @else if (requestResource.isLoading() && !request()) {
        <okr-spinner />
      } @else if (request(); as request) {
        <ion-card>
          <ion-card-content>
            <h2>{{ request.title }}</h2>
            <p>
              <ion-chip>{{ stateLabel() }}</ion-chip>
              @if (request.topicKey) { <ion-chip outline>{{ store.topicLabelMap()[request.topicKey] ?? request.topicKey }}</ion-chip> }
            </p>
            <p><ion-note>{{ otherName() }}</ion-note></p>
            @if (request.description) { <p>{{ request.description }}</p> }
            <div>
              @for (channel of channelNames(); track channel) { <ion-chip outline>{{ channel }}</ion-chip> }
            </div>
            @if (contact(); as contact) {
              <p><strong>{{ store.i18n.contact_from_helper() }}</strong></p>
              <p>{{ contact.label ? contact.label + ': ' : '' }}{{ contact.helperContact }}</p>
            }
            <div class="actions">
              @if (request.matrixRoomId) {
                <ion-button (click)="store.openChat(request.matrixRoomId)">
                  <ion-icon slot="start" src="{{ 'chatbubbles' | svgIcon }}" />
                  <ion-label>{{ store.i18n.action_open_chat() }}</ion-label>
                </ion-button>
              }
              @if (request.state === 'accepted') {
                <ion-button (click)="store.startCall(request)">
                  <ion-icon slot="start" src="{{ 'video' | svgIcon }}" />
                  <ion-label>{{ store.i18n.action_call() }}</ion-label>
                </ion-button>
              }
              @for (action of buttonActions(); track action) {
                <ion-button fill="outline" (click)="store.runAction(request, action)"><ion-label>{{ label(action) }}</ion-label></ion-button>
              }
            </div>
          </ion-card-content>
        </ion-card>

        @if (request.thankedAt || isRated()) {
          <ion-card>
            <ion-card-content>
              @if (request.thankedAt) { <p>{{ store.i18n.notice_thanked() }}</p> }
              @if (isRated()) { <p>{{ store.i18n.notice_rated() }}</p> }
            </ion-card-content>
          </ion-card>
        }

        @if (others().length > 0) {
          <ion-card>
            <ion-card-content><strong>{{ store.i18n.suggest_others() }}</strong></ion-card-content>
          </ion-card>
          @for (helper of others(); track helper.okey) {
            <okr-uhu-helper-card [helper]="helper" [i18n]="store.i18n" [topicLabels]="store.topicLabelMap()" (click)="store.openHelper(helper, request.topicKey)" />
          }
        }
      } @else {
        <okr-empty-list [message]="store.i18n.empty_requests()" />
      }
    </ion-content>
  `,
})
export class UhuRequestPage {
  protected readonly store = inject(UhuStore);

  /** route param (withComponentInputBinding) */
  public readonly key = input<string>();

  protected readonly requestResource = rxResource({
    params: () => ({ key: this.store.enabled() ? this.key() : undefined }),
    stream: ({ params }) => (params.key ? this.store.readRequest(params.key) : of(undefined)),
  });
  protected readonly request = computed(() => this.requestResource.value());
  private readonly actor = computed<'requester' | 'helper'>(() => (this.request()?.requesterPersonKey === this.store.personKey() ? 'requester' : 'helper'));

  /** the contact details the helper gave; the document exists only once they were given */
  protected readonly contactResource = rxResource({
    params: () => ({ key: this.request()?.state === 'accepted' || this.request()?.state === 'done' ? this.request()?.okey : undefined }),
    stream: ({ params }) => (params.key ? this.store.readContact(params.key) : of(undefined)),
  });
  protected readonly contact = computed(() => this.contactResource.value() ?? undefined);

  private readonly actionsResource = resource({
    params: () => {
      const request = this.request();
      return request ? { request, actor: this.actor() } : undefined;
    },
    loader: ({ params }) => this.store.actionsFor(params.request, params.actor),
  });
  /** the chat is its own button above; «Kontakt angeben» and the lifecycle actions follow */
  protected readonly buttonActions = computed<UhuRowAction[]>(() => (this.actionsResource.value() ?? []).filter((a) => a !== 'open_chat' && !(a === 'rate' && this.isRated())));
  protected readonly isRated = computed(() => {
    const request = this.request();
    return !!request && this.actor() === 'requester' && this.store.rated()[request.okey] === true;
  });
  protected readonly others = computed(() => {
    const request = this.request();
    return request && (request.state === 'declined' || request.state === 'expired') && this.actor() === 'requester'
      ? this.store.otherHelpersFor(request) : [];
  });

  protected readonly stateLabel = computed(() => (this.request() ? uhuStateLabel(this.store.i18n, this.request()?.state ?? 'requested') : ''));
  protected readonly otherName = computed(() => (this.actor() === 'requester' ? this.request()?.helperName : this.request()?.requesterName) ?? '');
  protected readonly channelNames = computed(() => {
    const i18n = this.store.i18n;
    return (this.request()?.preferredChannels ?? []).map((c: UhuChannel) => {
      switch (c) {
        case 'chat': return i18n.channel_chat();
        case 'call': return i18n.channel_call();
        case 'email': return i18n.channel_email();
        default: return i18n.channel_external();
      }
    });
  });

  protected label(action: UhuRowAction): string {
    return uhuActionLabel(this.store.i18n, action);
  }
}
