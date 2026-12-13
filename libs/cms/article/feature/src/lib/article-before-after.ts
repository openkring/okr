import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';

import { beforeAfterClip, beforeAfterFromKey, beforeAfterFromPointer, BeforeAfterBlockView, clampBeforeAfter, SECTION_I18N_KEYS } from '@okr/cms-section-util';
import { ENV } from '@okr/shared-config';
import { I18nService } from '@okr/shared-i18n';
import { ImgDirective } from '@okr/shared-ui';
import { getImgixUrl, toAbsoluteImageUrl } from '@okr/shared-util-core';

/**
 * The before/after block of an article: two pictures of the same scene laid exactly over each other. The before picture
 * sets the size; the after picture covers the same box and is clipped at the divider, so dragging the divider (or the
 * arrow keys on its handle) reveals one over the other. `horizontal` moves left/right, `vertical` up/down.
 * `inert` (the editor's canvas): the divider stays where the block says, so a tap selects the block.
 */
@Component({
  selector: 'okr-article-before-after',
  standalone: true,
  imports: [ImgDirective],
  styles: [`
    :host { display: block; }
    .stage { position: relative; line-height: 0; overflow: hidden; border-radius: 4px; user-select: none; -webkit-user-select: none; touch-action: pan-y; cursor: ew-resize; }
    .stage.vertical { touch-action: pan-x; cursor: ns-resize; }
    .stage.inert { cursor: default; }
    .stage img { display: block; width: 100%; height: auto; pointer-events: none; -webkit-user-drag: none; }
    .stage img.after { position: absolute; inset: 0; height: 100%; object-fit: cover; }
    .divider { position: absolute; background: #fff; box-shadow: 0 0 4px rgb(0 0 0 / 0.6); pointer-events: none; }
    .horizontal .divider { top: 0; bottom: 0; width: 2px; transform: translateX(-1px); }
    .vertical .divider { left: 0; right: 0; height: 2px; transform: translateY(-1px); }
    .handle { position: absolute; width: 44px; height: 44px; margin: -22px 0 0 -22px; border-radius: 50%; border: 2px solid #fff;
      background: rgb(0 0 0 / 0.45); box-shadow: 0 1px 4px rgb(0 0 0 / 0.5); display: flex; align-items: center; justify-content: center;
      padding: 0; cursor: inherit; touch-action: none; }
    .handle:focus-visible { outline: 3px solid var(--ion-color-primary); outline-offset: 2px; }
    .handle svg { width: 26px; height: 26px; fill: #fff; }
    .vertical .handle svg { transform: rotate(90deg); }
    .tag { position: absolute; line-height: 1.2; padding: 3px 8px; border-radius: 4px; font-size: 0.85rem; background: rgb(0 0 0 / 0.55);
      color: #fff; pointer-events: none; transition: opacity 0.15s ease; }
    .tag.before { top: 8px; left: 8px; }
    .horizontal .tag.after { top: 8px; right: 8px; }
    .vertical .tag.after { bottom: 8px; left: 8px; }
  `],
  template: `
    @let v = view();
    <div class="stage" [class]="v.orientation" [class.inert]="inert()" (pointerdown)="onPointerDown($event)" (pointermove)="onPointerMove($event)"
         (pointerup)="dragging.set(false)" (pointercancel)="dragging.set(false)">
      <img okrImg class="before" [src]="beforeUrl()" [alt]="v.before.altText || v.beforeLabel" />
      <img okrImg class="after" [src]="afterUrl()" [alt]="v.after.altText || v.afterLabel" [style.clip-path]="clip()" />
      @if (v.beforeLabel) { <span class="tag before" [style.opacity]="position() < 8 ? 0 : 1">{{ v.beforeLabel }}</span> }
      @if (v.afterLabel) { <span class="tag after" [style.opacity]="position() > 92 ? 0 : 1">{{ v.afterLabel }}</span> }
      <div class="divider" [style.left.%]="v.orientation === 'horizontal' ? position() : null" [style.top.%]="v.orientation === 'vertical' ? position() : null"></div>
      <button type="button" class="handle" role="slider" [attr.tabindex]="inert() ? -1 : null"
              [style.left.%]="v.orientation === 'horizontal' ? position() : 50" [style.top.%]="v.orientation === 'vertical' ? position() : 50"
              [attr.aria-label]="i18n.slider()" [attr.aria-orientation]="v.orientation"
              aria-valuemin="0" aria-valuemax="100" [attr.aria-valuenow]="rounded()" [attr.aria-valuetext]="rounded() + ' %'"
              (keydown)="onKey($event)">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6 3 12l6 6V6zm6 0v12l6-6-6-6z" /></svg>
      </button>
    </div>
  `
})
export class ArticleBeforeAfter {
  protected readonly i18n = inject(I18nService).translateAll({ slider: SECTION_I18N_KEYS.article_beforeAfter_slider });
  private readonly imgixBaseUrl = inject(ENV).services.imgixBaseUrl;

  // inputs
  public readonly view = input.required<BeforeAfterBlockView>();
  /** drawn in the article editor: the divider does not move */
  public readonly inert = input(false);

  protected readonly beforeUrl = computed(() => this.url(this.view().before.url));
  protected readonly afterUrl = computed(() => this.url(this.view().after.url));
  /** divider position in percent; back at the start whenever the block's start changes */
  protected readonly position = linkedSignal(() => clampBeforeAfter(this.view().start));
  protected readonly rounded = computed(() => Math.round(this.position()));
  protected readonly clip = computed(() => beforeAfterClip(this.position(), this.view().orientation));
  protected readonly dragging = signal(false);

  protected onPointerDown(event: PointerEvent): void {
    if (this.inert() || event.button !== 0) return;
    const stage = event.currentTarget as HTMLElement;
    stage.setPointerCapture?.(event.pointerId);
    this.dragging.set(true);
    this.moveTo(event);
    (stage.querySelector('.handle') as HTMLElement | null)?.focus({ preventScroll: true });
  }

  protected onPointerMove(event: PointerEvent): void {
    if (this.dragging()) this.moveTo(event);
  }

  protected onKey(event: KeyboardEvent): void {
    if (this.inert()) return;
    const next = beforeAfterFromKey(this.position(), event.key, event.shiftKey);
    if (next === undefined) return;
    event.preventDefault();
    this.position.set(next);
  }

  private moveTo(event: PointerEvent): void {
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    this.position.set(beforeAfterFromPointer(rect, event.clientX, event.clientY, this.view().orientation));
  }

  private url(path: string): string {
    return path ? toAbsoluteImageUrl(getImgixUrl(path), this.imgixBaseUrl) : '';
  }
}
