import { afterNextRender, effect, ElementRef, inject, Injector } from '@angular/core';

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
