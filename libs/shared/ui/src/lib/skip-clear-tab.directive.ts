import { afterNextRender, DestroyRef, Directive, ElementRef, inject } from '@angular/core';

/**
 * Ionic renders the clearInput button inside ion-input as a real <button>, so Tab stops on it
 * before reaching the next field. Ionic exposes neither a prop nor a CSS part for it, so we take
 * it out of the tab order by hand. ion-input has no shadow DOM: the button is a plain descendant.
 *
 * Usage: just add the directive to a component's imports; it matches every
 * <ion-input clearInput> / <ion-input [clearInput]="..."> in that template.
 */
@Directive({
  selector: 'ion-input[clearInput]',
  standalone: true
})
export class SkipClearTab {
  constructor() {
    const el = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    const destroyRef = inject(DestroyRef);

    // Stencil renders on its own schedule and creates the button anew whenever clearInput,
    // readonly or disabled changes, so watch for it instead of patching once.
    afterNextRender(() => {
      const patch = () => el.querySelector('.input-clear-icon:not([tabindex="-1"])')?.setAttribute('tabindex', '-1');
      patch();
      const observer = new MutationObserver(patch);
      observer.observe(el, { childList: true, subtree: true });
      destroyRef.onDestroy(() => observer.disconnect());
    });
  }
}
