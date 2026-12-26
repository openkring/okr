import { Component, computed, DestroyRef, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import { IonButton, IonButtons, IonHeader, IonIcon, IonMenuButton, IonNote, IonTitle, IonToolbar, ModalController } from '@ionic/angular';

import { SvgIconPipe } from '@okr/shared-pipes';
import { AppNavigationService, autofocusFirstField, dismissOverlay, VoiceSearchService } from '@okr/shared-util-angular';
import { coerceBoolean, toLettersOnly, toSpokenTerm } from '@okr/shared-util-core';

import { Searchbar } from './searchbar';
import { I18nService, TranslatePipe } from '@okr/shared-i18n';
import { AsyncPipe } from '@angular/common';

export interface HeaderI18n {
  title: string;
  /** optional: replaces `title` on small screens (width <= 600px), e.g. 'Einladen' for 'Personen einladen'. */
  shortTitle?: string;
  placeholder?: string;
}

@Component({
  selector: 'okr-header',
  standalone: true,
  imports: [
    SvgIconPipe, TranslatePipe, AsyncPipe,
    IonHeader, IonToolbar, IonButtons, IonMenuButton, IonTitle, IonIcon, IonButton, IonNote,
    Searchbar
  ],
  template: `
    <ion-header>
      <ion-toolbar color="secondary" [style.--okr-title-inset.px]="titleInset()">
        @if(!isModalDialog()) {
          <ion-buttons slot="start">
            <ion-menu-button />
          </ion-buttons>
        }
        @if(i18n().shortTitle; as shortTitle) {
          <ion-title>
            <span class="title-long">{{ i18n().title }}</span>
            <span class="title-short">{{ shortTitle }}</span>
          </ion-title>
        } @else {
          <ion-title>{{ i18n().title }}</ion-title>
        }
        <!-- page content for the title bar's end, LEFT of the buttons (e.g. the accounting books marker):
             <okr-header …><x okrHeaderEnd slot="end" /></okr-header> -->
        <ng-content select="[okrHeaderEnd]" />
        @if(isRootPage() === false) {
          <ion-buttons slot="end">
            <!-- optional (i) button, e.g. the rules of a game; rendered LEFT of the action button. -->
            @if(infoTitle()) {
              <ion-button (click)="infoClicked.emit()" title="{{ infoTitle() }}" [attr.aria-label]="infoTitle()">
                <ion-icon slot="icon-only" src="{{ 'info-circle' | svgIcon }}" />
              </ion-button>
            }
            <!-- optional page/modal action, rendered LEFT of the close button; the task modal
                 uses it as the 'advanced settings' toggle. -->
            @if(actionIcon()) {
              <ion-button (click)="actionClicked.emit()" title="{{ actionTitle() }}">
                <ion-icon slot="icon-only" src="{{ actionIcon() | svgIcon }}" />
              </ion-button>
            }
            @if(shouldShowCloseButton()) {
              <ion-button (click)="back()" [attr.title]="closeTitle() || null" [attr.aria-label]="closeTitle() || null">
                <ion-icon slot="icon-only" src="{{'cancel' | svgIcon }}" />
              </ion-button>
            }
          </ion-buttons>
        }
      </ion-toolbar>
      @if(isSearchablePage()) {
        <ion-toolbar color="light">
          <okr-searchbar [lettersOnly]="lettersOnly()" [autofocus]="!isVoiceSearch()" [searchTerm]="voiceTerm()" (ionInput)="onSearchTermChange($event)"
            placeholder="{{ isListening() ? ('@shared/ui.search.listening' | translate | async) : (i18n().placeholder ?? ('@search.placeholder' | translate | async)) }}" />
          @if(isVoiceSearch()) {
            <ion-buttons slot="end">
              <ion-button class="mic" [class.listening]="isListening()" [attr.aria-pressed]="isListening()"
                [attr.aria-label]="(isListening() ? '@shared/ui.search.voiceStop' : '@shared/ui.search.voice') | translate | async"
                (click)="toggleVoice()">
                <ion-icon slot="icon-only" src="{{ 'mic' | svgIcon }}" />
              </ion-button>
            </ion-buttons>
          }
        </ion-toolbar>
        @if(voiceNote(); as note) {
          <ion-toolbar color="light">
            <ion-note class="voice-note" role="status">{{ note | translate | async }}</ion-note>
          </ion-toolbar>
        }
      }
    </ion-header>
  `,
  styles: [`
    .back-button-text { display: none; }
    .title-short { display: none; }
    .voice-note { display: block; padding: 0 16px 8px; }
    .mic.listening { --color: var(--ion-color-danger); animation: mic-pulse 1.2s ease-in-out infinite; }
    @keyframes mic-pulse { 50% { opacity: 0.4; } }
    @media (prefers-reduced-motion: reduce) { .mic.listening { animation: none; } }
    /* Ionic's own tint is nearly invisible on the coloured toolbar */
    ion-button[title] { --background-hover: currentColor; --background-hover-opacity: 0.25; }
    /* iOS centres the title absolutely and reserves 90px on BOTH sides for buttons — in a narrow
       modal that cut 'Person wählen' to 'Person wä…'. Reserve only what the buttons need. */
    :host-context(.ios) ion-title {
      padding-inline-start: var(--okr-title-inset, 90px);
      padding-inline-end: var(--okr-title-inset, 90px);
    }
    @media (width <= 600px) {
      .title-long { display: none; }
      .title-short { display: inline; }
    }
  `]
})
export class Header {
  private readonly appNavigationService = inject(AppNavigationService);
  private readonly modalController = inject(ModalController, { optional: true });
  private readonly voiceSearch = inject(VoiceSearchService);
  private readonly i18nService = inject(I18nService);

  // inputs
  public searchTerm = model(''); // search term for the search bar
  public i18n = input.required<HeaderI18n>();
  public isModal = input(false);
  public isRoot = input(false);
  public isSearchable = input(false);
  /** searchable only: the search accepts letters and spaces only (see Searchbar.lettersOnly) */
  public lettersOnly = input(false);
  /**
   * searchable only: the search term is spoken (VoiceSearchService). The opener starts listening in its own tap;
   * the mic button here listens again. No autofocus, so the on-screen keyboard stays away. Typing still works.
   */
  public voice = input(false);
  public showCloseButton = input(true);
  public closeTitle = input('');        // tooltip and aria-label of the close button
  public actionIcon = input('');        // '' hides the action button
  public actionTitle = input('');       // tooltip of the action button
  public infoTitle = input('');         // '' hides the (i) button; else its tooltip and aria-label

  // coerced boolean inputs
  protected isModalDialog = computed(() => coerceBoolean(this.isModal()));
  protected isRootPage = computed(() => coerceBoolean(this.isRoot()));
  protected isSearchablePage = computed(() => coerceBoolean(this.isSearchable()));
  protected shouldShowCloseButton = computed(() => coerceBoolean(this.showCloseButton()));

  protected isVoiceSearch = computed(() => coerceBoolean(this.voice()) && this.voiceSearch.supported);
  protected isListening = computed(() => this.isVoiceSearch() && this.voiceSearch.state() === 'listening');
  /** What the search field shows in voice mode, spoken or typed; '' otherwise (the field keeps its own value). */
  protected voiceTerm = signal('');
  protected voiceNote = computed(() => {
    if (!this.isVoiceSearch()) return '';
    switch (this.voiceSearch.state()) {
      case 'denied': return '@shared/ui.search.voiceDenied';
      case 'failed': return '@shared/ui.search.voiceFailed';
      default: return '';
    }
  });

  /**
   * Room the centred iOS title must keep free on each side: the wider of the two button groups
   * (a toolbar icon button is ~48px), plus a small gap. The title is centred, so both sides get it.
   */
  protected titleInset = computed(() => {
    const start = this.isModalDialog() ? 0 : 1;
    const end = this.isRootPage() ? 0
      : (this.infoTitle() ? 1 : 0) + (this.actionIcon() ? 1 : 0) + (this.shouldShowCloseButton() ? 1 : 0);
    return Math.max(start, end) * 48 + 8;
  });

  // outputs
  public actionClicked = output();
  public infoClicked = output();

  constructor() {
    // a modal is a form container: its first field gets the caret (forms may override it with [autofocus])
    autofocusFirstField(() => this.isModalDialog());
    effect(() => {
      if (!this.isVoiceSearch()) return;
      const spoken = toSpokenTerm(this.voiceSearch.text());
      untracked(() => {
        // a hyphen separates two words here: dropping it would glue 'Müller-Meier' together
        const term = this.lettersOnly() ? toLettersOnly(spoken.replace(/-/g, ' ')) : spoken;
        this.voiceTerm.set(term);
        this.searchTerm.set(term);
      });
    });
    inject(DestroyRef).onDestroy(() => {
      if (this.isVoiceSearch()) this.voiceSearch.reset();
    });
  }

  protected toggleVoice(): void {
    if (this.isListening()) this.voiceSearch.stop();
    else this.voiceSearch.listen(this.i18nService.getActiveLang());
  }

  public back(): void {
    if (this.isModal()) {
      // The modal may already be closing (double tap, backdrop dismiss); dismissOverlay keeps
      // Ionic's 'overlay does not exist' rejection from escaping unhandled (SCS-5G).
      void dismissOverlay(this.modalController, null, 'cancel');
    } else {
      this.appNavigationService.back();
    }
  }

  protected onSearchTermChange($event: Event): void {
    const target = $event.target as HTMLInputElement;
    let value = target.value ?? '';
    if (this.lettersOnly()) {
      const cleaned = toLettersOnly(value);
      if (cleaned !== value) target.value = cleaned;
      value = cleaned;
    }
    if (this.isVoiceSearch()) {
      this.voiceTerm.set(value);
      if (this.isListening()) this.voiceSearch.cancel(); // the user types instead
    }
    this.searchTerm.set(value);
  }
}
