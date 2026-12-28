import { Component, DestroyRef, ElementRef, OnInit, afterNextRender, computed, inject, input, viewChild } from '@angular/core';
import { IonSearchbar } from '@ionic/angular';

import { coerceBoolean, toLettersOnly } from '@okr/shared-util-core';

/** an overlay that is on screen; the inline ones stay in the DOM while hidden */
const OPEN_OVERLAY = ['ion-modal', 'ion-popover', 'ion-action-sheet', 'ion-alert', 'ion-loading']
  .map((tag) => `${tag}:not(.overlay-hidden)`).join(', ');

@Component({
  selector: 'okr-searchbar',
  standalone: true,
  imports: [
    IonSearchbar
  ],
  styles: [`
    ion-searchbar {
      padding-top: 0 !important;
      padding-bottom: 0 !important;
    }
  `],
  template: `
      <ion-searchbar  #bksearch
        type="search"
        inputmode="search"
        enterkeyhint="search"
        autocorrect="off"
        autocomplete="off"
        autocapitalize="words"
        [spellcheck]="false"
        show-clear-button="always"
        (beforeinput)="onBeforeInput($event)"
        [disabled]="isDisabled()"
        [debounce]="debounce()"
        [placeholder]="placeholder()"
        [value]="searchTerm()">
      </ion-searchbar>
  `
})
export class Searchbar implements OnInit {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly destroyRef = inject(DestroyRef);

  // inputs
  public searchTerm = input('');
  public placeholder = input('');
  public disabled = input(false);
  public debounce = input(500);
  /**
   * true: only letters and spaces can be typed (a name search, e.g. the kiosk crew picker).
   * A web page cannot pick the iPad's keyboard layout, so the other keys stay visible — they just
   * do nothing. The Header strips anything that slips through (paste, dictation).
   */
  public lettersOnly = input(false);

  // coerced boolean inputs
  protected isDisabled = computed(() => coerceBoolean(this.disabled()));

  // view children
  protected okrSearch = viewChild<IonSearchbar>('bksearch');

  // fires ionInput event for every change of the value
  // fires ionChange event when the value has been committed by the user, i.e. element loses focus or the 'enter' key is pressed.

  /**
   * sets focus into the search input field
   * see https://stackoverflow.com/questions/45786205/how-to-focus-ion-searchbar-on-button-click#45786266
   */
  protected onBeforeInput(event: Event): void {
    if (!coerceBoolean(this.lettersOnly())) return;
    const data = (event as InputEvent).data;
    // Only a key press without any letter is refused. The keyboard's microphone delivers a whole phrase at once,
    // often with a full stop: refusing it would drop everything that was said. The Header cleans it instead.
    if (data && toLettersOnly(data) === '') event.preventDefault();
  }

  private readonly focus = () => void this.okrSearch()?.setFocus();

  constructor() {
    // In a modal, the overlay moves focus to itself once it has presented — a slow first render
    // (a long list) pushed that past the timer below and the caret was lost. Focus after it too.
    // afterNextRender: only then is the host inside the ion-modal.
    afterNextRender(() => {
      const host = this.host.nativeElement;
      const modal = host.closest('ion-modal');
      if (modal) modal.addEventListener('ionModalDidPresent', this.focus, { once: true });
      else this.focusOnReturn(host);
    });
  }

  /**
   * Ionic keeps a page alive while others are on top of it, so ngOnInit does not run when the user
   * comes back: focus again when the page is entered, and when a modal closed and left the focus nowhere.
   */
  private focusOnReturn(host: HTMLElement): void {
    const abort = new AbortController();
    this.destroyRef.onDestroy(() => abort.abort());
    const refocus = () => {
      // e.g. a search field further down on a dashboard: focusing it would scroll the page
      const { top, bottom, height } = host.getBoundingClientRect();
      if (height > 0 && top >= 0 && bottom <= window.innerHeight) this.focus();
    };
    host.closest('.ion-page')?.addEventListener('ionViewDidEnter', refocus, { signal: abort.signal });
    document.addEventListener('ionModalDidDismiss', () => setTimeout(() => {
      // Ionic gives the focus back itself when it can; another open overlay keeps it
      const isFocusLost = !document.activeElement || document.activeElement === document.body;
      if (isFocusLost && !document.querySelector(OPEN_OVERLAY)) refocus();
    }, 100), { signal: abort.signal });
  }

  ngOnInit() {
    setTimeout(this.focus, 500);
  }
}
