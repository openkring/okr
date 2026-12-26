import { afterNextRender, DestroyRef, effect, ElementRef, inject, Injector } from '@angular/core';

/**
 * Puts the caret into a field when its form opens. Call it in the constructor of the field component.
 *
 * One attempt after 500 ms (a page, a form that renders late) and one after the surrounding modal has
 * presented: the overlay moves the focus to itself at that moment, and a slow first render pushes it
 * past the timer, which lost the caret.
 */
export function autofocusOnOpen(enabled: () => boolean, focus: () => void): void {
  const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  const injector = inject(Injector);

  effect((onCleanup) => {
    if (!enabled()) return;
    const abort = new AbortController();
    const timer = setTimeout(focus, 500);
    onCleanup(() => {
      clearTimeout(timer);
      abort.abort();
    });
    // only after the render is the host inside the ion-modal
    afterNextRender(() => {
      const modal = host.closest('ion-modal');
      modal?.addEventListener('ionModalDidPresent', () => {
        if (!isTypingElsewhere(modal, host)) focus();
      }, { once: true, signal: abort.signal });
    }, { injector });
  });
}

/** true if the user is already in another text field of the container: never pull the caret away. */
export function isTypingElsewhere(container: Element, host: Element): boolean {
  const active = container.ownerDocument.activeElement;
  return !!active && container.contains(active) && !host.contains(active)
    && active.matches('input, textarea, [contenteditable="true"]');
}

/** Everything a form asks the user to fill in. Toggles are left out: at the top of a form they switch its view. */
const FORM_FIELDS = [
  'ion-input', 'ion-textarea', 'ion-select', 'ion-checkbox', 'ion-radio', '[contenteditable="true"]',
  'ion-item', 'ion-button', // only as the opener of a select, see isOpenField
].join(',');
const OVERLAYS = 'ion-modal, ion-popover, ion-action-sheet, ion-alert';
/** ms after the start; a form that waits for its data renders late */
const FIRST_FIELD_ATTEMPTS = [150, 500, 1000, 2000];

/**
 * Puts the caret into the first field of a form, for forms whose first field does not ask for it with
 * `[autofocus]`. `okr-header` calls it for its modal; a form that opens on a page calls it itself, without
 * `isModal`, in its constructor.
 *
 * It does nothing once the focus is in the container (an `[autofocus]` field, a search field, the user),
 * and finds nothing in a read-only form.
 */
export function autofocusFirstField(isModal?: () => boolean): void {
  const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  const abort = new AbortController();
  let timers: ReturnType<typeof setTimeout>[] = [];
  const stop = () => timers.forEach(clearTimeout);

  const start = (container: HTMLElement) => {
    timers = FIRST_FIELD_ATTEMPTS.map((ms) => setTimeout(() => {
      if (isFocusTaken(container)) return stop();
      const field = findFirstField(container);
      if (field) focusField(field); // the next attempt stops, or tries again if the field was not ready
    }, ms));
  };

  afterNextRender(() => {
    if (!isModal) return start(host);
    if (!isModal()) return;
    const modal = host.closest('ion-modal');
    modal?.addEventListener('ionModalDidPresent', (event) => {
      if (event.target === modal) start(modal);
    }, { signal: abort.signal });
  });
  inject(DestroyRef).onDestroy(() => {
    stop();
    abort.abort();
  });
}

/** true if the focus is already inside the container, in an overlay above it or in a text field elsewhere. */
export function isFocusTaken(container: Element): boolean {
  const active = container.ownerDocument.activeElement;
  if (!active || active === container || active.contains(container)) return false;
  if (container.contains(active)) return true;
  const overlay = active.closest(OVERLAYS);
  return (!!overlay && !overlay.contains(container)) || active.matches('input, textarea, [contenteditable="true"]');
}

/** The first visible field of a form (`<form>` or an `okr-…-form` component) the user can change. */
export function findFirstField(container: Element, isVisible = isRendered): HTMLElement | undefined {
  return [...container.querySelectorAll<HTMLElement>(FORM_FIELDS)]
    .find((el) => isInForm(el) && isOpenField(el) && isVisible(el));
}

function isRendered(el: Element): boolean {
  return el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
}

function isInForm(el: Element): boolean {
  for (let e: Element | null = el; e; e = e.parentElement) {
    if (e.localName === 'form' || /^okr-.*-form$/.test(e.localName)) return true;
  }
  return false;
}

function isOpenField(el: HTMLElement): boolean {
  const { disabled, readonly, button } = el as HTMLElement & { disabled?: boolean; readonly?: boolean; button?: boolean };
  if (disabled || readonly) return false;
  if (el.localName !== 'ion-item' && el.localName !== 'ion-button') return true;
  // okr-cat-select, okr-account-select, …: the item or button that opens the choice
  const isSelectOpener = !!el.parentElement && /^okr-.*-select$/.test(el.parentElement.localName);
  return isSelectOpener && (el.localName === 'ion-button' || !!button);
}

function focusField(field: HTMLElement): void {
  const inner = field.querySelector<HTMLElement>('input.native-input, textarea.native-textarea')
    ?? field.shadowRoot?.querySelector<HTMLElement>('button');
  // an opener contains a read-only input: its own button is the control
  const target = field.localName === 'ion-item' ? field.shadowRoot?.querySelector<HTMLElement>('button') : inner;
  (target ?? field).focus();
}
