import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, effect, ElementRef, inject, input, TemplateRef, viewChild } from '@angular/core';
import { IonIcon } from '@ionic/angular';

import { ENV } from '@okr/shared-config';
import { PresentationItem } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { ImgDirective } from '@okr/shared-ui';
import { getImgixUrl, toAbsoluteImageUrl } from '@okr/shared-util-core';

import { PresentationI18n } from '@okr/instruments-presentation-util';

/** imgix parameters for an image on the canvas: large enough for a full-screen stop, never upscaled. */
const IMAGE_PARAMS = 'auto=format,compress,enhance&fit=max&w=2000';

/**
 * The content of one canvas item, drawn inside the item's box (the canvas sizes, positions and
 * rotates the box). Text, image (through imgix), video (`active` plays it from the start, inactive
 * pauses it), document (icon + title, opens the file in a new tab), frame (border + title) and —
 * for kind `section` — whatever `itemTemplate` renders (the feature renders the CMS section there).
 */
@Component({
  selector: 'okr-presentation-item-view',
  standalone: true,
  imports: [NgTemplateOutlet, ImgDirective, IonIcon, SvgIconPipe],
  styles: [`
    :host { display: block; width: 100%; height: 100%; box-sizing: border-box; overflow: hidden; }
    .text { width: 100%; height: 100%; padding: 8px; box-sizing: border-box; font-size: 32px; line-height: 1.25;
            white-space: pre-wrap; word-break: break-word; color: var(--item-color, var(--ion-text-color)); }
    .media { position: relative; width: 100%; height: 100%; }
    .media img, .media video { width: 100%; height: 100%; object-fit: contain; background: transparent; }
    .caption { position: absolute; left: 0; right: 0; bottom: 0; padding: 4px 8px; font-size: 18px;
               background: rgba(0,0,0,.45); color: #fff; }
    .document { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px;
                width: 100%; height: 100%; padding: 16px; box-sizing: border-box; text-decoration: none;
                color: var(--ion-text-color); background: var(--ion-color-step-50, #f7f7f7);
                border: 1px solid var(--ion-color-step-200, #ccc); border-radius: 8px; }
    .document ion-icon { width: 40%; height: 40%; }
    .document .title { font-size: 24px; text-align: center; word-break: break-word; }
    .frame { width: 100%; height: 100%; box-sizing: border-box; border: 6px solid var(--item-color, var(--ion-color-medium));
             border-radius: 12px; }
    .frame .title { padding: 8px 16px; font-size: 40px; font-weight: 600; color: var(--item-color, var(--ion-text-color)); }
    .placeholder { display: flex; align-items: center; justify-content: center; width: 100%; height: 100%;
                   color: var(--ion-color-medium); border: 1px dashed var(--ion-color-medium); font-size: 20px; }
  `],
  template: `
    @let it = item();
    @switch (it.kind) {
      @case ('text') {
        <div class="text" [style.--item-color]="it.color || null">{{ it.text }}</div>
      }
      @case ('image') {
        <div class="media">
          @if (imageUrl()) {
            <img okrImg [src]="imageUrl()" [alt]="it.text" draggable="false" />
          } @else {
            <div class="placeholder">{{ i18n().contentUnavailable() }}</div>
          }
          @if (it.text) { <div class="caption">{{ it.text }}</div> }
        </div>
      }
      @case ('video') {
        <div class="media">
          @if (it.url) {
            <video #video [src]="it.url" controls playsinline preload="metadata"></video>
          } @else {
            <div class="placeholder">{{ i18n().contentUnavailable() }}</div>
          }
        </div>
      }
      @case ('document') {
        @if (it.url) {
          <a class="document" [href]="it.url" target="_blank" rel="noopener noreferrer" draggable="false">
            <ion-icon src="{{ 'document' | svgIcon }}" />
            @if (it.text) { <span class="title">{{ it.text }}</span> }
          </a>
        } @else {
          <div class="placeholder">{{ i18n().contentUnavailable() }}</div>
        }
      }
      @case ('frame') {
        <div class="frame" [style.--item-color]="it.color || null">
          @if (it.text) { <div class="title">{{ it.text }}</div> }
        </div>
      }
      @case ('section') {
        @if (itemTemplate(); as tpl) {
          <ng-container [ngTemplateOutlet]="tpl" [ngTemplateOutletContext]="{ $implicit: it }" />
        } @else {
          <div class="placeholder">{{ i18n().contentUnavailable() }}</div>
        }
      }
    }
  `,
})
export class PresentationItemView {
  private readonly imgixBaseUrl = inject(ENV).services.imgixBaseUrl;

  public readonly item = input.required<PresentationItem>();
  public readonly i18n = input.required<PresentationI18n>();
  /** true while the camera rests on this item: a video then plays from the start, otherwise it pauses. */
  public readonly active = input(false);
  /** Renders a `section` item (the feature lib draws the CMS section); without it a placeholder shows. */
  public readonly itemTemplate = input<TemplateRef<{ $implicit: PresentationItem }> | undefined>();

  private readonly video = viewChild<ElementRef<HTMLVideoElement>>('video');

  protected readonly imageUrl = computed(() => {
    const it = this.item();
    if (it.kind !== 'image' || !it.url) return '';
    const url = getImgixUrl(it.url, IMAGE_PARAMS);
    return url ? toAbsoluteImageUrl(url, this.imgixBaseUrl) : '';
  });

  constructor() {
    effect(() => {
      const el = this.video()?.nativeElement;
      if (!el) return;
      if (this.active()) {
        el.currentTime = 0;
        // autoplay can be refused by the browser (no user gesture yet); the controls stay usable
        el.play().catch(() => undefined);
      } else {
        el.pause();
      }
    });
  }
}
