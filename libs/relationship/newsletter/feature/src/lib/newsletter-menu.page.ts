import { Component, computed, inject, linkedSignal, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import {
  ActionSheetController, ActionSheetOptions, IonButton, IonButtons, IonChip, IonContent, IonHeader, IonIcon, IonItem, IonLabel,
  IonList, IonMenuButton, IonSegment, IonSegmentButton, IonTitle, IonToolbar,
} from '@ionic/angular';

import { GroupModel } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, ListFilter, Spinner } from '@okr/shared-ui';
import { AppNavigationService, createActionSheetButton, createActionSheetDivider, createActionSheetOptions, navigateByUrl } from '@okr/shared-util-angular';
import { nameMatches } from '@okr/shared-util-core';

import { NewsletterListsStore } from './newsletter.store';

type NewsletterTab = 'available' | 'subscribed' | 'managed';

/**
 * The «Newsletter» menu page (spec 1.213 §5.3), route `newsletter`: three tabs — «Verfügbar» (visible, not
 * subscribed), «Abonniert» (the reader's subscriptions) and «Verwalten» (the newsletters the reader manages,
 * with «Neuer Newsletter» for the tenant's managers). A row opens its actions; «Details» opens
 * `newsletter/:newsletterKey` (subscribers, past issues, edit).
 */
@Component({
  selector: 'okr-newsletter-menu-page',
  standalone: true,
  imports: [
    SvgIconPipe, Spinner, EmptyList, ListFilter,
    IonHeader, IonToolbar, IonButtons, IonButton, IonTitle, IonMenuButton, IonIcon,
    IonSegment, IonSegmentButton, IonContent, IonList, IonItem, IonLabel, IonChip,
  ],
  providers: [NewsletterListsStore],
  template: `
    <ion-header>
      <ion-toolbar color="secondary">
        <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
        <ion-title>{{ filteredCount() }}/{{ count() }} {{ store.i18n.list_title() }}</ion-title>
        @if (tab() === 'managed' && store.canCreate()) {
          <ion-buttons slot="end">
            <ion-button (click)="store.edit()" [title]="store.i18n.create()">
              <ion-icon slot="icon-only" src="{{ 'add' | svgIcon }}" />
            </ion-button>
          </ion-buttons>
        }
      </ion-toolbar>
      <ion-toolbar color="light">
        <ion-segment color="secondary" [value]="tab()" (ionChange)="onTabChanged($event)">
          <ion-segment-button value="available">
            <ion-label>{{ store.i18n.tab_available() }}</ion-label>
          </ion-segment-button>
          <ion-segment-button value="subscribed">
            <ion-label>{{ store.i18n.tab_subscribed() }}</ion-label>
          </ion-segment-button>
          @if (showManaged()) {
            <ion-segment-button value="managed">
              <ion-label>{{ store.i18n.tab_managed() }}</ion-label>
            </ion-segment-button>
          }
        </ion-segment>
      </ion-toolbar>
      <okr-list-filter (searchTermChanged)="searchTerm.set($event)" [mdSize]="6" />
    </ion-header>

    <ion-content>
      @if (isLoading()) {
        <okr-spinner />
      } @else if (filteredCount() === 0) {
        <okr-empty-list [message]="store.i18n.list_empty()" />
      } @else {
        <ion-list lines="inset">
          @for (nl of filtered(); track nl.okey) {
            <ion-item button [detail]="false" (click)="showActions(nl)">
              <ion-icon slot="start" src="{{ 'email' | svgIcon }}" />
              <ion-label class="ion-text-wrap">
                <h2>{{ nl.name }}</h2>
                @if (nl.subTitle) {
                  <p class="ion-hide-sm-down">{{ nl.subTitle }}</p>
                }
              </ion-label>
              @if (nl.parentName) {
                <ion-chip slot="end" color="medium" class="ion-hide-md-down">{{ nl.parentName }}</ion-chip>
              }
            </ion-item>
          }
        </ion-list>
      }
    </ion-content>
  `,
})
export class NewsletterMenuPage {
  protected readonly store = inject(NewsletterListsStore);
  private readonly actionSheetController = inject(ActionSheetController);
  private readonly appNavigationService = inject(AppNavigationService);
  private readonly router = inject(Router);
  private readonly imgixBaseUrl = this.store.appStore.env.services.imgixBaseUrl;

  protected readonly searchTerm = signal('');

  /** «Verwalten» for whoever manages a newsletter, and for the tenant's managers even before the first one exists. */
  protected readonly showManaged = computed(() => this.store.managed().length > 0 || this.store.canCreate());
  /** The tab the reader picked; it survives every reload (save, subscribe, leave). */
  private readonly chosenTab = signal<NewsletterTab | undefined>(undefined);
  /**
   * The opening tab, decided ONCE when the lists first arrive: «Abonniert» when the reader holds a subscription,
   * else «Verfügbar». Its source is a boolean, and a later value keeps the first decision, so a reload never moves it.
   */
  private readonly initialTab = linkedSignal<boolean, NewsletterTab | undefined>({
    source: () => this.store.hasLoaded(),
    computation: (loaded, previous) => previous?.value
      ?? (loaded ? untracked(() => this.store.subscribed().length > 0 ? 'subscribed' : 'available') : undefined),
  });
  protected readonly tab = computed<NewsletterTab>(() => this.chosenTab() ?? this.initialTab() ?? 'available');
  /** The spinner only before the first load; a reload keeps the list on screen. */
  protected readonly isLoading = computed(() => this.store.isLoading() && !this.store.hasLoaded());

  protected readonly current = computed(() => {
    switch (this.tab()) {
      case 'subscribed': return this.store.subscribed();
      case 'managed': return this.store.managed();
      default: return this.store.available();
    }
  });
  protected readonly count = computed(() => this.current().length);
  protected readonly filtered = computed(() => this.current().filter((nl) => nameMatches(nl.name, this.searchTerm())));
  protected readonly filteredCount = computed(() => this.filtered().length);

  protected onTabChanged($event: CustomEvent): void {
    const value = $event.detail.value as NewsletterTab;
    if (value === 'available' || value === 'subscribed' || value === 'managed') this.chosenTab.set(value);
  }

  /******************************** per-item actions ******************************************* */
  protected async showActions(nl: GroupModel): Promise<void> {
    const options = createActionSheetOptions(this.store.i18n.as_title());
    this.addActionSheetButtons(options, nl);
    await this.executeActions(options, nl);
  }

  private addActionSheetButtons(options: ActionSheetOptions, nl: GroupModel): void {
    const subscribed = this.store.isSubscribed(nl.okey);
    const managed = this.store.isManaged(nl.okey);
    if (subscribed || managed) {
      options.buttons.push(createActionSheetButton('newsletter.view', this.store.i18n.details(), this.imgixBaseUrl, 'eye-on'));
    }
    if (managed) {
      options.buttons.push(createActionSheetButton('newsletter.edit', this.store.i18n.edit(), this.imgixBaseUrl, 'edit'));
    }
    options.buttons.push(createActionSheetDivider());
    if (subscribed) {
      options.buttons.push(createActionSheetButton('newsletter.leave', this.store.i18n.leave(), this.imgixBaseUrl, 'stop-circle'));
    } else if (this.store.available().some((n) => n.okey === nl.okey)) {
      options.buttons.push(createActionSheetButton('newsletter.subscribe', this.store.i18n.subscribe(), this.imgixBaseUrl, 'add-circle'));
    }
    options.buttons.push(createActionSheetButton('cancel', this.store.i18n.cancel(), this.imgixBaseUrl, 'cancel'));
    if (options.buttons.length === 2) options.buttons = [];   // only divider + cancel → show nothing
  }

  private async executeActions(options: ActionSheetOptions, nl: GroupModel): Promise<void> {
    if (options.buttons.length === 0) return;
    const actionSheet = await this.actionSheetController.create(options);
    await actionSheet.present();
    const { data } = await actionSheet.onDidDismiss();
    if (!data) return;
    switch (data.action) {
      case 'newsletter.view': await this.openDetail(nl); break;
      case 'newsletter.edit': await this.store.edit(nl); break;
      case 'newsletter.subscribe': await this.store.subscribe(nl.okey); break;
      case 'newsletter.leave': await this.store.unsubscribe(nl); break;
    }
  }

  /** Opens the detail view; «back» returns to this page, not to the dashboard. */
  private async openDetail(nl: GroupModel): Promise<void> {
    const url = `/newsletter/${nl.okey}`;
    this.appNavigationService.resetLinkHistory(this.router.url);
    this.appNavigationService.pushLink(url);
    await navigateByUrl(this.router, url);
  }
}
