import { Component, ElementRef, OnInit, afterNextRender, computed, inject, input, viewChild } from '@angular/core';
import { IonSearchbar } from '@ionic/angular';

import { coerceBoolean, toLettersOnly } from '@okr/shared-util-core';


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

  // inputs
  public searchTerm = input('');
  public placeholder = input('');
  public disabled = input(false);
  public debounce = input(500);
  /** false: the caret (and the on-screen keyboard) stays away until the user taps the field. */
  public autofocus = input(true);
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
    if (data && toLettersOnly(data) !== data) event.preventDefault();
  }

  private readonly focus = () => {
    if (coerceBoolean(this.autofocus())) void this.okrSearch()?.setFocus();
  };

  constructor() {
    // In a modal, the overlay moves focus to itself once it has presented — a slow first render
    // (a long list) pushed that past the timer below and the caret was lost. Focus after it too.
    // afterNextRender: only then is the host inside the ion-modal.
    afterNextRender(() => {
      this.host.nativeElement.closest('ion-modal')?.addEventListener('ionModalDidPresent', this.focus, { once: true });
    });
  }

  ngOnInit() {
    setTimeout(this.focus, 500);
  }
}
