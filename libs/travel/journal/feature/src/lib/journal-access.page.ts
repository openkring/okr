import { Component, computed, DestroyRef, effect, inject, input, signal, untracked } from '@angular/core';
import {
  AlertController, IonBackButton, IonBadge, IonButton, IonButtons, IonCard, IonCardContent, IonCardHeader, IonCardTitle, IonContent, IonHeader, IonIcon,
  IonLabel, IonSegment, IonSegmentButton, IonSpinner, IonTitle, IonToolbar, ToastController,
} from '@ionic/angular';

import { AvatarDisplay } from '@okr/avatar-ui';
import { SvgIconPipe } from '@okr/shared-pipes';
import { RouteCircle, RouteMap } from '@okr/shared-ui';
import { fill, registerBundledIcons } from '@okr/shared-util-core';
import { guestErrorOf, JournalGuestService } from '@okr/travel-journal-data-access';
import {
  accessActions, accessBadges, accessCircleRadius, accessCount, accessDate, accessDevice, accessHintKey, accessPlace, accessWord,
  GIBS_BLUE_MARBLE, GuestAccessAction, GuestAccessBadge, GuestAccessRow, guestAccessTotals, GuestAccessView, newestAddresses,
} from '@okr/travel-journal-util';

import { showJournalError } from './journal-errors';
import { JournalGuestsSheet } from './journal-guests';
import { JOURNAL_ICONS } from './journal-icons';
import { JournalStore } from './journal.store';

type AccessFilter = 'all' | 'hint';

const BADGE_COLOR: Record<GuestAccessBadge, string> = { hint: 'warning', blocked: 'danger', expired: 'medium' };

/**
 * «Gästezugriffe»: who opened the journal, when, from where and on which kind of device, and what was read. For the
 * journal's authors, online only: everything comes in one answer of the `journalGuestAccess` callable, which refuses
 * everybody else. A row opens to the addresses and the actions on the guest's link.
 */
@Component({
  selector: 'okr-journal-access-page',
  imports: [
    AvatarDisplay, RouteMap, SvgIconPipe, IonBackButton, IonBadge, IonButton, IonButtons, IonCard, IonCardContent, IonCardHeader, IonCardTitle,
    IonContent, IonHeader, IonIcon, IonLabel, IonSegment, IonSegmentButton, IonSpinner, IonTitle, IonToolbar,
  ],
  styles: [`
    .page { max-width: 900px; margin: 0 auto; }
    .subtitle { font-size: 0.75rem; font-weight: normal; overflow: hidden; text-overflow: ellipsis; }
    .state { padding: 32px 16px; text-align: center; }
    .stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; margin: 10px; }
    .stat { text-align: center; padding: 6px 2px; border-radius: 8px; background: var(--ion-color-light); }
    .stat b { display: block; font-size: 1.2rem; }
    /* a step of the text colour: the medium colour is too dark on the dark cards */
    .stat span, .muted { font-size: 0.8rem; color: var(--ion-color-step-600, var(--ion-text-color-step-400, #666)); }
    .empty { margin: 16px; }
    ion-segment-button ion-label { white-space: normal; line-height: 1.3; }
    .guest, .ranking { color: var(--ion-text-color, #000); }
    .guest { border-top: 1px solid var(--ion-color-light); }
    .row { display: flex; align-items: center; gap: 10px; width: 100%; padding: 10px 0; background: none; border: none; color: inherit; font: inherit;
      text-align: left; cursor: pointer; }
    .main { flex: 1; min-width: 0; }
    .name { overflow-wrap: anywhere; font-size: 1rem; }
    /* a badge has no baseline of its own (contain: content): on the baseline it would sit too high */
    .row ion-badge { margin: 2px 6px 2px 0; vertical-align: middle; }
    .facts, .last { display: block; }
    .main .last { display: none; }
    .end { text-align: right; }
    .details { padding: 0 0 12px 40px; }
    .details p { margin: 0 0 8px; }
    .details .facts { display: none; }
    ul, ol { margin: 0; padding: 0; list-style: none; }
    li { padding: 6px 0; }
    .ip { overflow-wrap: anywhere; }
    .ranking li { display: flex; justify-content: space-between; gap: 12px; }
    .ranking .muted { flex: none; }
    .map { height: 320px; margin-bottom: 8px; }
    .map-card p { margin: 0 0 4px; }
    @media (max-width: 575.98px) {
      ion-card { margin-inline: 5px; }
      ion-segment-button { --padding-start: 4px; --padding-end: 4px; font-size: 0.75rem; letter-spacing: 0; text-transform: none; }
      .row .facts, .end .last { display: none; }
      .main .last { display: block; }
      .end { white-space: nowrap; }
      .details { padding-left: 0; }
      .details .facts { display: block; }
      .map { height: 260px; }
    }
  `],
  template: `
    <ion-header>
      <ion-toolbar color="secondary">
        <ion-buttons slot="start"><ion-back-button [defaultHref]="'/journal/' + journalKey()" /></ion-buttons>
        <ion-title>{{ i18n.access_title() }}<div class="subtitle">{{ journal()?.title }}</div></ion-title>
        <ion-buttons slot="end">
          <ion-button (click)="info()" [attr.aria-label]="i18n.info()"><ion-icon slot="icon-only" src="{{ 'info-circle' | svgIcon }}" /></ion-button>
        </ion-buttons>
      </ion-toolbar>
    </ion-header>
    <ion-content>
      <div class="page">
        @if (view(); as view) {
          @if (view.rows.length > 0) {
            <div class="stats">
              @for (stat of stats(); track $index) {
                <div class="stat"><b>{{ stat.value }}</b><span>{{ stat.label }}</span></div>
              }
            </div>
          }
          @if (totals().opened === 0) { <p class="empty">{{ i18n.access_empty() }}</p> }

          @if (view.rows.length > 0) {
            <ion-card class="guests-card">
              <ion-card-header><ion-card-title>{{ i18n.list_group_guests() }}</ion-card-title></ion-card-header>
              <ion-card-content>
                @if (totals().opened > 0) {
                  <ion-segment [value]="filter()" (ionChange)="setFilter($event.detail.value)">
                    <ion-segment-button value="all"><ion-label>{{ i18n.access_filter_all() }}</ion-label></ion-segment-button>
                    <ion-segment-button value="hint"><ion-label>{{ i18n.access_filter_hint() }}</ion-label></ion-segment-button>
                  </ion-segment>
                }
                @for (row of shownRows(); track row.key) {
                  <div class="guest">
                    <button type="button" class="row" [attr.aria-expanded]="row.key === expandedKey()" (click)="toggle(row.key)">
                      <span aria-hidden="true"><okr-avatar-display [avatars]="[row.person]" [showName]="false" [showAbsence]="false" /></span>
                      <span class="main">
                        <span class="name">{{ row.name }}</span>&ngsp;
                        @for (badge of row.badges; track badge.key) { <ion-badge [color]="badge.color">{{ badge.text }}</ion-badge> }
                        <span class="muted last">{{ row.last }}</span>
                        <span class="muted facts">{{ row.facts }}</span>
                      </span>
                      <span class="end">
                        {{ row.visits }}
                        <span class="muted last">{{ row.last }}</span>
                      </span>
                      <ion-icon aria-hidden="true" src="{{ (row.key === expandedKey() ? 'chevron-up' : 'chevron-down') | svgIcon }}" />
                    </button>
                    @if (row.key === expandedKey()) {
                      <div class="details">
                        @if (row.hint) { <p class="hint">{{ row.hint }}</p> }
                        <p class="muted facts">{{ row.facts }}</p>
                        <ul>
                          @for (address of row.addresses; track $index) {
                            <li><span class="ip">{{ address.ip }}</span> · {{ address.place }}<br /><span class="muted">{{ address.facts }}</span></li>
                          } @empty {
                            <li class="muted">{{ i18n.access_no_addresses() }}</li>
                          }
                          @if (row.moreAddresses) { <li class="muted">{{ row.moreAddresses }}</li> }
                        </ul>
                        @for (action of row.actions; track action) {
                          <ion-button size="small" fill="outline" [color]="action === 'block' ? 'danger' : 'primary'" [attr.data-action]="action"
                            [disabled]="busy()" (click)="act(action, row)">{{ actionLabel(action) }}</ion-button>
                        }
                      </div>
                    }
                  </div>
                } @empty {
                  <p class="empty">{{ i18n.access_filter_none() }}</p>
                }
              </ion-card-content>
            </ion-card>
          }

          @if (view.places.length > 0 || view.unknownPlaceVisits > 0) {
            <ion-card class="map-card">
              <ion-card-header><ion-card-title>{{ i18n.access_map_title() }}</ion-card-title></ion-card-header>
              <ion-card-content>
                @if (view.places.length > 0) {
                  <div class="map"><okr-route-map [tiles]="mapTiles" [circles]="circles()" /></div>
                  <p class="muted">{{ i18n.access_map_note() }}</p>
                }
                @if (unknownPlaces(); as line) { <p class="muted unknown-places">{{ line }}</p> }
                <!-- the wording MaxMind requires, in English in every language -->
                <p class="muted" lang="en">This product includes GeoLite Data created by MaxMind, available from
                  <a href="https://www.maxmind.com" target="_blank" rel="noopener noreferrer">https://www.maxmind.com</a>.</p>
              </ion-card-content>
            </ion-card>
          }

          @if (ranking().length > 0) {
            <ion-card class="ranking-card">
              <ion-card-header><ion-card-title>{{ i18n.access_footprints_title() }}</ion-card-title></ion-card-header>
              <ion-card-content>
                <ol class="ranking">
                  @for (footprint of ranking(); track footprint.key) {
                    <li><span class="name">{{ footprint.title }}</span><span class="muted">{{ footprint.facts }}</span></li>
                  }
                </ol>
              </ion-card-content>
            </ion-card>
          }
        } @else if (failed()) {
          <div class="state error" role="alert">
            <p>{{ i18n.access_load_error() }}</p>
            <ion-button (click)="retry()">{{ i18n.access_retry() }}</ion-button>
          </div>
        } @else {
          <div class="state" role="status" [attr.aria-label]="i18n.guest_loading()"><ion-spinner aria-hidden="true" /></div>
        }
      </div>
    </ion-content>
  `,
})
export class JournalAccessPage {
  private readonly store = inject(JournalStore);
  private readonly sheet = inject(JournalGuestsSheet);
  private readonly guestService = inject(JournalGuestService);
  private readonly alertController = inject(AlertController);
  private readonly toastController = inject(ToastController);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly i18n = this.store.i18n;

  public readonly journalKey = input.required<string>();

  /** The free satellite map: the page asks Google for no tiles. */
  protected readonly mapTiles = GIBS_BLUE_MARBLE;
  /** The last answer; it stays on screen while the next one loads. */
  protected readonly view = signal<GuestAccessView | undefined>(undefined);
  protected readonly failed = signal(false);
  protected readonly busy = signal(false);
  protected readonly filter = signal<AccessFilter>('all');
  protected readonly expandedKey = signal('');
  private loading = false;
  private loadRun = 0;

  protected readonly journal = computed(() => this.store.journals().find((j) => j.key === this.journalKey()));
  private readonly lang = computed(() => {
    this.i18n.access_title(); // changes with the language, which is no signal itself
    return this.store.i18nService.getActiveLang() || 'de';
  });
  protected readonly totals = computed(() => guestAccessTotals(this.view()?.rows ?? []));
  protected readonly stats = computed(() => {
    const { i18n } = this;
    const lang = this.lang();
    const { guests, opened, visits, comments, reactions } = this.totals();
    return [
      { value: fill(i18n.access_opened_of(), { opened, guests }), label: accessWord(guests, i18n.access_opened_one(), i18n.access_opened(), lang) },
      { value: visits, label: accessWord(visits, i18n.access_visits_one(), i18n.access_visits(), lang) },
      { value: comments, label: accessWord(comments, i18n.access_comments_one(), i18n.access_comments(), lang) },
      { value: reactions, label: accessWord(reactions, i18n.access_reactions_one(), i18n.access_reactions(), lang) },
    ];
  });
  private readonly rows = computed(() => (this.view()?.rows ?? []).map((row) => this.rowOf(row)));
  protected readonly shownRows = computed(() => (this.filter() === 'hint' ? this.rows().filter((r) => r.hint) : this.rows()));
  /** Compared by content: a new array redraws the circles and closes an open popup. */
  protected readonly circles = computed<RouteCircle[]>(() => {
    const places = this.view()?.places ?? [];
    const busiest = Math.max(0, ...places.map((p) => p.visits));
    return places.map((p) => ({
      lat: p.latitude, lng: p.longitude, radius: accessCircleRadius(p.visits, busiest),
      label: accessPlace(p.city, p.country, this.lang()) || this.i18n.access_unknown_place(), detail: this.visitsAndGuests(p),
    }));
  }, { equal: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
  protected readonly unknownPlaces = computed(() => {
    const count = this.view()?.unknownPlaceVisits ?? 0;
    if (count === 0) return '';
    return fill(accessWord(count, this.i18n.access_unknown_places_one(), this.i18n.access_unknown_places(), this.lang()), { count });
  });
  protected readonly ranking = computed(() => (this.view()?.footprints ?? [])
    .map((f) => ({ key: f.key, title: f.title || this.i18n.untitled(), facts: this.visitsAndGuests(f) })));

  public constructor() {
    registerBundledIcons(JOURNAL_ICONS);
    void this.store.init();
    // on entry, and when the page is reused for another journal: nothing of the previous one stays
    effect(() => {
      this.journalKey();
      untracked(() => {
        this.view.set(undefined);
        this.filter.set('all');
        this.expandedKey.set('');
        this.retry();
      });
    });
  }

  /** Back on a page that Ionic kept in its stack: load again. On the first entry the effect has already started. */
  public ionViewWillEnter(): void {
    if (!this.loading) void this.load();
  }

  protected retry(): void {
    this.failed.set(false);
    void this.load();
  }

  protected setFilter(value: unknown): void {
    this.filter.set(value === 'hint' ? 'hint' : 'all');
  }

  protected toggle(key: string): void {
    this.expandedKey.update((open) => (open === key ? '' : key));
  }

  protected async info(): Promise<void> {
    const alert = await this.alertController.create({
      header: this.i18n.access_title(), message: this.i18n.access_info(), buttons: [this.i18n.guest_visit_notice_ok()],
    });
    await alert.present();
  }

  protected actionLabel(action: GuestAccessAction): string {
    switch (action) {
      case 'block': return this.i18n.guest_revoke();
      case 'letIn': return this.i18n.access_let_in();
      case 'newLink': return this.i18n.access_new_link();
    }
  }

  protected async act(action: GuestAccessAction, row: { person: GuestAccessRow['person'] }): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      await this.sheet[action](this.journalKey(), row.person, () => void this.load());
    } finally {
      this.busy.set(false);
    }
  }

  /** Only the newest call may change the page. With content on screen a failure is a toast, else the error state. */
  private async load(): Promise<void> {
    if (this.destroyRef.destroyed) return; // a link renewed from here may finish after the page was left
    const run = ++this.loadRun;
    const journalKey = this.journalKey();
    this.loading = true;
    try {
      const view = (await this.sheet.isOnline()) ? await this.guestService.access(journalKey) : undefined;
      if (run !== this.loadRun || this.destroyRef.destroyed) return;
      if (view) {
        this.view.set(view);
        if (!view.rows.some((r) => r.hint)) this.filter.set('all');
      }
      this.failed.set(!this.view()); // offline: the toast has said so
    } catch (error) {
      if (run !== this.loadRun || this.destroyRef.destroyed) return;
      if (guestErrorOf(error).code === 'permission-denied') this.view.set(undefined); // no author any more
      if (this.view()) await showJournalError(this.toastController, this.i18n, error);
      else this.failed.set(true);
    } finally {
      if (run === this.loadRun) this.loading = false;
    }
  }

  private rowOf(row: GuestAccessRow) {
    const { i18n } = this;
    const lang = this.lang();
    const name = this.sheet.nameOf(row.person) || i18n.access_unnamed();
    const badgeText: Record<GuestAccessBadge, string> = {
      hint: i18n.access_badge_hint(), blocked: i18n.access_badge_blocked(), expired: i18n.access_badge_expired(),
    };
    const dated = (template: string, iso: string) => fill(template, { date: accessDate(iso, lang) || i18n.access_never() });
    const { shown, more } = newestAddresses(row.addresses);
    return {
      key: row.person.key, name,
      person: this.sheet.nameOf(row.person) ? row.person : { ...row.person, name1: name }, // the confirmations name the guest
      badges: accessBadges(row).map((key) => ({ key, color: BADGE_COLOR[key], text: badgeText[key] })),
      actions: accessActions(row.state),
      hint: row.hint ? fill(i18n[accessHintKey(row.hint)](), { kinds: row.hint.kinds, countries: row.hint.countries }) : '',
      visits: this.visits(row.visits),
      last: dated(i18n.access_last(), row.lastAt),
      facts: [
        dated(i18n.access_first(), row.firstAt),
        accessCount(row.comments, i18n.access_comments_one(), i18n.access_comments(), lang),
        accessCount(row.reactions, i18n.access_reactions_one(), i18n.access_reactions(), lang),
        accessCount(row.ipCount, i18n.access_ips_one(), i18n.access_ips(), lang),
      ].join(' · '),
      moreAddresses: more > 0 ? fill(accessWord(more, i18n.access_more_addresses_one(), i18n.access_more_addresses(), lang), { count: more }) : '',
      addresses: shown.map((a) => ({
        ip: a.ip || i18n.access_unknown_ip(),
        place: accessPlace(a.city, a.country, lang) || i18n.access_unknown_place(),
        facts: [accessDevice(a.os, a.browser, i18n.access_unknown()), this.visits(a.visits), dated(i18n.access_last(), a.lastAt)].join(' · '),
      })),
    };
  }

  private visits(count: number): string {
    return accessCount(count, this.i18n.access_visits_one(), this.i18n.access_visits(), this.lang());
  }

  private visitsAndGuests({ visits, guests }: { visits: number; guests: number }): string {
    return `${this.visits(visits)} · ${accessCount(guests, this.i18n.access_guests_one(), this.i18n.access_guests(), this.lang())}`;
  }
}
