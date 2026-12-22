import { afterNextRender, Component, computed, DestroyRef, effect, ElementRef, inject, input, PLATFORM_ID, signal, untracked, viewChild } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { IonButton, IonContent, IonIcon } from '@ionic/angular';

import { SvgIconPipe } from '@okr/shared-pipes';

import { PresentationCanvas } from '@okr/instruments-presentation-ui';
import { Camera, cameraForRect, effectiveStops, isSyncMessage, nextStopIndex, presentationChannelName, PresentationSyncMessage, prevStopIndex, stopRect } from '@okr/instruments-presentation-util';

import { PresentationSectionItem } from './presentation-section-item';
import { PresentationStore } from './presentation.store';

/** mm:ss (minutes keep counting past 59). */
function formatElapsed(totalSeconds: number): string {
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/**
 * Presenter view (`/presentation/presenter/:presentationKey`), opened by the player in a second window
 * on the same device. It follows the player over a BroadcastChannel (`hello` → `state`) and steers it
 * (`goto`). It shows the current and the next stop in two small canvases, the notes of the current stop,
 * and the time since the page opened. Without a player it works standalone: the index is local.
 */
@Component({
  selector: 'okr-presentation-presenter-page',
  standalone: true,
  providers: [PresentationStore],
  imports: [SvgIconPipe, PresentationCanvas, PresentationSectionItem, IonContent, IonButton, IonIcon],
  styles: [`
    .layout { display: grid; grid-template-columns: 2fr 1fr; grid-template-rows: auto 1fr; gap: 12px; padding: 12px; height: 100%; box-sizing: border-box; }
    .bar { grid-column: 1 / -1; display: flex; align-items: center; gap: 12px; }
    .bar .spacer { flex: 1; }
    .timer { font-size: 1.6rem; font-variant-numeric: tabular-nums; }
    .caption { display: block; font-size: .8rem; opacity: .7; }
    .panel { display: flex; flex-direction: column; gap: 4px; min-height: 0; }
    .view { position: relative; flex: 1; min-height: 160px; background: #000; border-radius: 8px; overflow: hidden; }
    .side { display: flex; flex-direction: column; gap: 12px; min-height: 0; }
    .side .view { flex: none; height: 30vh; }
    .notes { white-space: pre-wrap; overflow: auto; flex: 1; font-size: 1.1rem; }
    .muted { opacity: .6; }
  `],
  template: `
    <ion-content>
      <div class="layout">
        <div class="bar">
          <ion-button fill="clear" (click)="prev()" [disabled]="index() <= 0" [title]="store.i18n.prev()">
            <ion-icon slot="icon-only" src="{{ 'chevron-back' | svgIcon }}" />
          </ion-button>
          <span>{{ index() + 1 }} / {{ count() }}</span>
          <ion-button fill="clear" (click)="next()" [disabled]="!nextExists()" [title]="store.i18n.next()">
            <ion-icon slot="icon-only" src="{{ 'chevron-forward' | svgIcon }}" />
          </ion-button>
          <span class="spacer"></span>
          <div>
            <span class="caption">{{ store.i18n.elapsed() }}</span>
            <span class="timer">{{ elapsedText() }}</span>
          </div>
        </div>

        <div class="panel">
          <span class="caption">{{ store.i18n.currentStop() }}</span>
          <div class="view" #currentView>
            @if (presentation(); as p) {
              @if (currentCamera(); as cam) {
                <okr-presentation-canvas [items]="p.items" [camera]="cam" [background]="p.background"
                  [itemTemplate]="sectionTemplate" [i18n]="store.i18n" />
              }
            }
          </div>
        </div>

        <div class="side">
          <div class="panel">
            <span class="caption">{{ store.i18n.nextStop() }}</span>
            <div class="view" #nextView>
              @if (presentation(); as p) {
                @if (nextCamera(); as cam) {
                  <okr-presentation-canvas [items]="p.items" [camera]="cam" [background]="p.background"
                    [itemTemplate]="sectionTemplate" [i18n]="store.i18n" />
                }
              }
            </div>
          </div>
          <div class="panel" style="flex: 1">
            <span class="caption">{{ store.i18n.notes() }}</span>
            @if (notes(); as n) {
              <div class="notes">{{ n }}</div>
            } @else {
              <div class="notes muted">{{ store.i18n.noNotes() }}</div>
            }
          </div>
        </div>
      </div>
    </ion-content>

    <ng-template #sectionTemplate let-item>
      <okr-presentation-section-item [sectionKey]="item.refKey" [i18n]="store.i18n" [currentUser]="store.currentUser()" />
    </ng-template>
  `,
})
export class PresentationPresenterPage {
  protected readonly store = inject(PresentationStore);
  private readonly destroyRef = inject(DestroyRef);
  private readonly isBrowser = isPlatformBrowser(inject(PLATFORM_ID));
  private readonly currentView = viewChild<ElementRef<HTMLElement>>('currentView');
  private readonly nextView = viewChild<ElementRef<HTMLElement>>('nextView');

  /** Route param, bound by withComponentInputBinding(). */
  public readonly presentationKey = input('');

  protected readonly presentation = computed(() =>
    this.store.presentationResource.hasValue() ? this.store.presentation() : undefined);
  private readonly stops = computed(() => {
    const p = this.presentation();
    return p ? effectiveStops(p) : [];
  });
  protected readonly count = computed(() => this.stops().length);

  /** Followed from the player, moved locally when there is none. */
  private readonly rawIndex = signal(0);
  protected readonly index = computed(() => Math.min(Math.max(0, this.rawIndex()), Math.max(0, this.count() - 1)));
  private readonly nextIdx = computed(() => {
    const p = this.presentation();
    return p ? nextStopIndex(this.index(), this.count(), p.loop) : this.index();
  });
  protected readonly nextExists = computed(() => this.count() > 0 && this.nextIdx() !== this.index());

  protected readonly notes = computed(() => this.stops()[this.index()]?.notes ?? '');

  private readonly currentSize = signal({ w: 0, h: 0 });
  private readonly nextSize = signal({ w: 0, h: 0 });
  protected readonly currentCamera = computed(() => this.cameraAt(this.index(), this.currentSize()));
  protected readonly nextCamera = computed(() => (this.nextExists() ? this.cameraAt(this.nextIdx(), this.nextSize()) : undefined));

  private readonly elapsedSeconds = signal(0);
  protected readonly elapsedText = computed(() => formatElapsed(this.elapsedSeconds()));

  private channel: BroadcastChannel | undefined;

  constructor() {
    effect(() => {
      const key = this.presentationKey();
      if (key) this.store.setPresentationKey(key);
    });

    // open the channel once, ask the player where it is
    effect(() => {
      const key = this.presentationKey();
      if (!key || !this.isBrowser || this.channel || typeof BroadcastChannel === 'undefined') return;
      const channel = new BroadcastChannel(presentationChannelName(key));
      channel.onmessage = (e: MessageEvent<unknown>) => {
        const msg = e.data;
        if (isSyncMessage(msg) && msg.type === 'state') this.rawIndex.set(msg.index);
      };
      this.channel = channel;
      channel.postMessage({ type: 'hello' } satisfies PresentationSyncMessage);
    });

    afterNextRender(() => {
      this.watchSize(this.currentView(), this.currentSize);
      this.watchSize(this.nextView(), this.nextSize);
      const timer = setInterval(() => this.elapsedSeconds.update(s => s + 1), 1000);
      this.destroyRef.onDestroy(() => clearInterval(timer));
    });

    this.destroyRef.onDestroy(() => {
      this.channel?.close();
      this.channel = undefined;
    });
  }

  protected prev(): void {
    this.goTo(prevStopIndex(this.index(), this.count()));
  }

  protected next(): void {
    this.goTo(this.nextIdx());
  }

  /** Moves locally and tells the player (which answers with its own `state`). */
  private goTo(i: number): void {
    if (this.count() === 0) return;
    this.rawIndex.set(i);
    this.channel?.postMessage({ type: 'goto', index: i } satisfies PresentationSyncMessage);
  }

  private cameraAt(i: number, size: { w: number; h: number }): Camera | undefined {
    const p = this.presentation();
    const stop = this.stops()[i];
    if (!p || !stop || size.w <= 0 || size.h <= 0) return undefined; // cameraForRect would return MIN_ZOOM for 0×0
    return cameraForRect(stopRect(stop, p), size.w, size.h);
  }

  private watchSize(ref: ElementRef<HTMLElement> | undefined, target: { set(v: { w: number; h: number }): void }): void {
    const el = ref?.nativeElement;
    if (!el) return;
    const measure = (): void => target.set({ w: el.clientWidth, h: el.clientHeight });
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => measure());
    observer.observe(el);
    this.destroyRef.onDestroy(() => observer.disconnect());
  }
}
