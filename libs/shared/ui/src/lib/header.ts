import { Component, computed, inject, input, model, output } from '@angular/core';
import { IonButton, IonButtons, IonHeader, IonIcon, IonMenuButton, IonTitle, IonToolbar, ModalController } from '@ionic/angular';

import { SvgIconPipe } from '@okr/shared-pipes';
import { AppNavigationService, autofocusFirstField, dismissOverlay } from '@okr/shared-util-angular';
import { coerceBoolean, toLettersOnly } from '@okr/shared-util-core';

import { Searchbar } from './searchbar';
import { TranslatePipe } from '@okr/shared-i18n';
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
    IonHeader, IonToolbar, IonButtons, IonMenuButton, IonTitle, IonIcon, IonButton,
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
          <okr-searchbar [lettersOnly]="lettersOnly()" (ionInput)="onSearchTermChange($event)" placeholder="{{ i18n().placeholder ?? ('@search.placeholder' | translate | async) }}" />
        </ion-toolbar>
      }
    </ion-header>
  `,
  styles: [`
    .back-button-text { display: none; }
    .title-short { display: none; }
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

  // inputs
  public searchTerm = model(''); // search term for the search bar
  public i18n = input.required<HeaderI18n>();
  public isModal = input(false);
  public isRoot = input(false);
  public isSearchable = input(false);
  /** searchable only: the search accepts letters and spaces only (see Searchbar.lettersOnly) */
  public lettersOnly = input(false);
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
      // a dictated 'Müller-Meier' is two words here: dropping the hyphen would glue them together
      const cleaned = toLettersOnly(value.replace(/-/g, ' '));
      if (cleaned !== value) target.value = cleaned;
      value = cleaned;
    }
    this.searchTerm.set(value);
  }
}
