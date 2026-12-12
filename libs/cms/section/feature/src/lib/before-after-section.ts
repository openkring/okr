import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { IonCard, IonCardContent } from '@ionic/angular';

import { beforeAfterClip, beforeAfterFromKey, beforeAfterFromPointer, clampBeforeAfter } from '@okr/cms-section-util';
import { ENV } from '@okr/shared-config';
import { BEFORE_AFTER_CONFIG_SHAPE, BeforeAfterConfig, BeforeAfterSection } from '@okr/shared-models';
import { ImgDirective, OptionalCardHeader } from '@okr/shared-ui';
import { getImgixUrl, toAbsoluteImageUrl } from '@okr/shared-util-core';

import { SectionStore } from './section.store';

/**
 * Two pictures of the same scene laid exactly over each other. The before picture sets the size; the after
 * picture covers the same box and is clipped at the divider, so dragging the divider (or using the arrow keys
 * on its handle) reveals one over the other. `horizontal` moves left/right, `vertical` up/down.
 */
@Component({
  selector: 'okr-before-after-section',
  standalone: true,
  imports: [ImgDirective, OptionalCardHeader, IonCard, IonCardContent],
  styles: [`
    ion-card-content { padding: 0px; }
    ion-card { padding: 0px; margin: 0px; border: 0px; box-shadow: none !important; }
    .stage { position: relative; line-height: 0; overflow: hidden; user-select: none; -webkit-user-select: none; touch-action: pan-y; cursor: ew-resize; }
    .stage.vertical { touch-action: pan-x; cursor: ns-resize; }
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
    .empty { color: var(--ion-color-medium); padding: 16px; line-height: 1.4; }
  `],
  template: `
  @if (section(); as section) {
    <ion-card>
      <okr-optional-card-header [intro]="section.intro" [introPosition]="section.introPosition" [title]="section.title" [subTitle]="section.subTitle" />
      <ion-card-content>
        @let c = config();
        @if (beforeUrl() && afterUrl()) {
          <div class="stage" [class]="c.orientation" (pointerdown)="onPointerDown($event)" (pointermove)="onPointerMove($event)"
               (pointerup)="dragging.set(false)" (pointercancel)="dragging.set(false)">
            <img okrImg class="before" [src]="beforeUrl()" [alt]="c.before.altText || c.beforeLabel || section.title" />
            <img okrImg class="after" [src]="afterUrl()" [alt]="c.after.altText || c.afterLabel || section.title" [style.clip-path]="clip()" />
            @if (c.beforeLabel) { <span class="tag before" [style.opacity]="position() < 8 ? 0 : 1">{{ c.beforeLabel }}</span> }
            @if (c.afterLabel) { <span class="tag after" [style.opacity]="position() > 92 ? 0 : 1">{{ c.afterLabel }}</span> }
            <div class="divider" [style.left.%]="c.orientation === 'horizontal' ? position() : null" [style.top.%]="c.orientation === 'vertical' ? position() : null"></div>
            <button type="button" class="handle" role="slider"
                    [style.left.%]="c.orientation === 'horizontal' ? position() : 50" [style.top.%]="c.orientation === 'vertical' ? position() : 50"
                    [attr.aria-label]="store.i18n.beforeAfter_slider()" [attr.aria-orientation]="c.orientation"
                    aria-valuemin="0" aria-valuemax="100" [attr.aria-valuenow]="rounded()" [attr.aria-valuetext]="rounded() + ' %'"
                    (keydown)="onKey($event)">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6 3 12l6 6V6zm6 0v12l6-6-6-6z" /></svg>
            </button>
          </div>
        } @else {
          <div class="empty">{{ store.i18n.beforeAfter_empty() }}</div>
        }
      </ion-card-content>
    </ion-card>
  }
  `
})
export class BeforeAfterSectionComponent {
  protected readonly store = inject(SectionStore);
  private readonly imgixBaseUrl = inject(ENV).services.imgixBaseUrl;

  public section = input<BeforeAfterSection>();

  protected readonly config = computed<BeforeAfterConfig>(() => ({ ...BEFORE_AFTER_CONFIG_SHAPE, ...this.section()?.properties }));
  protected readonly beforeUrl = computed(() => this.url(this.config().before?.url));
  protected readonly afterUrl = computed(() => this.url(this.config().after?.url));
  /** divider position in percent; reset when the configured start changes */
  protected readonly position = linkedSignal(() => clampBeforeAfter(this.config().start));
  protected readonly rounded = computed(() => Math.round(this.position()));
  protected readonly clip = computed(() => beforeAfterClip(this.position(), this.config().orientation));
  protected readonly dragging = signal(false);

  protected onPointerDown(event: PointerEvent): void {
    if (event.button !== 0) return;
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
    const next = beforeAfterFromKey(this.position(), event.key, event.shiftKey);
    if (next === undefined) return;
    event.preventDefault();
    this.position.set(next);
  }

  private moveTo(event: PointerEvent): void {
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    this.position.set(beforeAfterFromPointer(rect, event.clientX, event.clientY, this.config().orientation));
  }

  private url(path: string | undefined): string {
    return path ? toAbsoluteImageUrl(getImgixUrl(path), this.imgixBaseUrl) : '';
  }
}
