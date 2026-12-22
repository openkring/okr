import { isPlatformBrowser } from '@angular/common';
import { afterNextRender, Component, computed, DestroyRef, effect, ElementRef, inject, input, PLATFORM_ID, signal, untracked, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import { IonButton, IonContent, IonIcon } from '@ionic/angular';

import { SvgIconPipe } from '@okr/shared-pipes';
import { AppNavigationService, navigateByUrl } from '@okr/shared-util-angular';

import { PresentationCanvas } from '@okr/instruments-presentation-ui';
import { isSyncMessage, presentationChannelName, PresentationSyncMessage } from '@okr/instruments-presentation-util';

import { PresentationPlayer } from './presentation-player';
import { PresentationSectionItem } from './presentation-section-item';
import { PresentationStore } from './presentation.store';

/** A tap on one of these belongs to the element (video controls, links), never to next/prev. */
const INTERACTIVE = 'a, button, ion-button, input, textarea, select, video, audio, [contenteditable="true"]';
/** Keys typed into one of these are text, not player commands. */
const TEXT_INPUT = 'input, textarea, select, ion-input, ion-textarea, ion-searchbar, [contenteditable="true"]';

/** A frame loop on requestAnimationFrame (setTimeout where there is none, e.g. SSR). */
function createPlayer(): PresentationPlayer {
  if (typeof requestAnimationFrame === 'undefined') {
    return new PresentationPlayer(() => Date.now(), cb => setTimeout(cb, 16) as unknown as number, id => clearTimeout(id));
  }
  return new PresentationPlayer(() => performance.now(), cb => requestAnimationFrame(cb), id => cancelAnimationFrame(id));
}

/**
 * Full-screen player of one presentation (`/presentation/:presentationKey`). Shows a start screen
 * first: the start button (or the first tap / key) asks for full screen — browsers only grant it on a
 * user gesture — and starts the `PresentationPlayer`, whose camera drives the controlled canvas.
 *
 * Keys: → / Space / PageDown next, ← / PageUp back, Home first stop, `p` auto on/off; Escape leaves the
 * browser's full screen. A tap on the right half goes on, on the left half back. The item of the
 * current stop is `active` (a video plays once the camera has arrived). The close button goes back
 * through `AppNavigationService`.
 *
 * A presentation the user may not read (a draft opened by a member) resolves to undefined and shows
 * the «not available» note.
 */
@Component({
  selector: 'okr-presentation-player-page',
  standalone: true,
  providers: [PresentationStore],
  imports: [SvgIconPipe, PresentationCanvas, PresentationSectionItem, IonContent, IonButton, IonIcon],
  host: { '(document:keydown)': 'onKeyDown($event)' },
  styles: [`
    :host { background: #000; }
    ion-content { --background: #000; }
    .stage { position: absolute; inset: 0; overflow: hidden; }
    .canvas { position: absolute; inset: 0; }
    .splash { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center;
              gap: 16px; padding: 24px; text-align: center; color: #fff; }
    .splash h1 { margin: 0; font-size: 2rem; }
    .splash p { margin: 0; max-width: 40rem; opacity: .8; }
    .controls { position: absolute; right: 12px; bottom: 12px; display: flex; align-items: center; gap: 4px;
                padding: 4px; border-radius: 24px; background: rgba(0, 0, 0, .45); color: #fff; opacity: .35;
                transition: opacity .2s; }
    .controls:hover, .controls:focus-within { opacity: 1; }
    .controls ion-button { --color: #fff; margin: 0; }
    .counter { padding: 0 8px; font-variant-numeric: tabular-nums; font-size: .9rem; }
  `],
  template: `
    <ion-content [scrollY]="false">
      <div class="stage" #stage (click)="onTap($event)">
        @if (presentation(); as p) {
          @if (started()) {
            <okr-presentation-canvas class="canvas"
              [items]="p.items"
              [camera]="player.camera()"
              [background]="p.background"
              [activeKey]="player.activeKey()"
              [itemTemplate]="sectionTemplate"
              [i18n]="store.i18n"
              [style.opacity]="player.opacity()"
            />
          } @else {
            <div class="splash">
              <h1>{{ p.name }}</h1>
              @if (p.description) {
                <p>{{ p.description }}</p>
              }
              <ion-button (click)="begin(); $event.stopPropagation()">
                <ion-icon slot="start" src="{{ 'play' | svgIcon }}" />{{ store.i18n.start() }}
              </ion-button>
            </div>
          }
        } @else if (unavailable()) {
          <div class="splash"><p>{{ store.i18n.unavailable() }}</p></div>
        }

        <div class="controls" (click)="$event.stopPropagation()">
          @if (started()) {
            <ion-button fill="clear" (click)="player.prev()" [disabled]="player.isFirst()" [title]="store.i18n.prev()">
              <ion-icon slot="icon-only" src="{{ 'chevron-back' | svgIcon }}" />
            </ion-button>
            <span class="counter">{{ player.index() + 1 }} / {{ player.count() }}</span>
            <ion-button fill="clear" (click)="player.next()" [disabled]="player.isLast() && !loop()" [title]="store.i18n.next()">
              <ion-icon slot="icon-only" src="{{ 'chevron-forward' | svgIcon }}" />
            </ion-button>
            <ion-button [fill]="player.auto() ? 'solid' : 'clear'" (click)="toggleAuto()"
                        [title]="player.auto() ? store.i18n.autoOff() : store.i18n.autoOn()">
              <ion-icon slot="icon-only" src="{{ 'repeat' | svgIcon }}" />
            </ion-button>
          }
          @if (store.canEdit()) {
            <ion-button fill="clear" (click)="openPresenterView()" [title]="store.i18n.presenterView()">
              <ion-icon slot="icon-only" src="{{ 'presentation' | svgIcon }}" />
            </ion-button>
          }
          <ion-button fill="clear" (click)="openPrint()" [title]="store.i18n.print()">
            <ion-icon slot="icon-only" src="{{ 'download' | svgIcon }}" />
          </ion-button>
          <ion-button fill="clear" (click)="close()" [title]="store.i18n.exit()">
            <ion-icon slot="icon-only" src="{{ 'close' | svgIcon }}" />
          </ion-button>
        </div>
      </div>
    </ion-content>

    <ng-template #sectionTemplate let-item>
      <okr-presentation-section-item [sectionKey]="item.refKey" [i18n]="store.i18n" [currentUser]="store.currentUser()" />
    </ng-template>
  `,
})
export class PresentationPlayerPage {
  protected readonly store = inject(PresentationStore);
  private readonly appNavigationService = inject(AppNavigationService);
  private readonly router = inject(Router);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly destroyRef = inject(DestroyRef);
  private readonly isBrowser = isPlatformBrowser(inject(PLATFORM_ID));
  private readonly stage = viewChild<ElementRef<HTMLElement>>('stage');

  /** Route param, bound by withComponentInputBinding(). */
  public readonly presentationKey = input('');

  protected readonly player = createPlayer();
  protected readonly started = signal(false);

  /** Undefined while loading, for a missing document and for one the user may not read. */
  protected readonly presentation = computed(() =>
    this.store.presentationResource.hasValue() ? this.store.presentation() : undefined);
  protected readonly unavailable = computed(() => !this.store.presentationResource.isLoading() && !this.presentation());
  protected readonly loop = computed(() => this.presentation()?.loop ?? false);

  /** The stage's measured size; 0×0 until the first layout. */
  private readonly size = signal({ w: 0, h: 0 });

  private channel: BroadcastChannel | undefined;

  constructor() {
    effect(() => {
      const key = this.presentationKey();
      if (key) this.store.setPresentationKey(key);
    });

    // the presenter view (second window) talks to us over a BroadcastChannel, once the presentation is loaded
    effect(() => {
      const key = this.presentationKey();
      if (!key || !this.presentation() || !this.isBrowser || this.channel || typeof BroadcastChannel === 'undefined') return;
      const channel = new BroadcastChannel(presentationChannelName(key));
      channel.onmessage = (e: MessageEvent<unknown>) => this.onSyncMessage(e.data);
      this.channel = channel;
    });

    // tell the presenter view about every real change (signals only notify on a changed value, so no echo loop)
    effect(() => {
      const index = this.player.index();
      const auto = this.player.auto();
      const channel = this.channel;
      if (!channel || !this.presentation()) return;
      untracked(() => this.send({ type: 'state', index, auto }));
    });

    // keep the camera fitted to the stage (window resize, entering/leaving full screen)
    effect(() => {
      const { w, h } = this.size();
      if (this.started() && w > 0 && h > 0) untracked(() => this.player.resize(w, h));
    });

    afterNextRender(() => {
      const el = this.stage()?.nativeElement;
      if (!el) return;
      const measure = (): void => this.size.set({ w: el.clientWidth, h: el.clientHeight });
      measure();
      if (typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(() => measure());
      observer.observe(el);
      this.destroyRef.onDestroy(() => observer.disconnect());
    });

    this.destroyRef.onDestroy(() => {
      this.channel?.close();
      this.channel = undefined;
      this.player.destroy();
    });
  }

  /*-------------------------- commands --------------------------------*/

  /** Start on a user gesture: full screen is only granted then. */
  protected begin(): void {
    const p = this.presentation();
    const { w, h } = this.size();
    if (this.started() || !p || w <= 0 || h <= 0) return;
    this.requestFullscreen();
    this.player.start(p, w, h);
    this.started.set(true);
  }

  protected toggleAuto(): void {
    this.player.setAuto(!this.player.auto());
  }

  /** The notes are the editor's tool: a second window on the same device follows this player. */
  protected openPresenterView(): void {
    const key = this.presentationKey();
    if (!this.isBrowser || !key) return;
    window.open(`/presentation/presenter/${key}`, '_blank');
  }

  protected async openPrint(): Promise<void> {
    const key = this.presentationKey();
    if (!key) return;
    const url = `/presentation/print/${key}`;
    this.appNavigationService.resetLinkHistory(this.router.url);
    this.appNavigationService.pushLink(url);
    await navigateByUrl(this.router, url);
  }

  protected close(): void {
    if (typeof document !== 'undefined' && document.fullscreenElement) {
      void document.exitFullscreen().catch(() => undefined);
    }
    this.appNavigationService.back();
  }

  /*-------------------------- input --------------------------------*/

  /** Right half of the stage = next, left half = back; the first tap starts. */
  protected onTap(event: MouseEvent): void {
    const target = event.target as HTMLElement | null;
    if (target?.closest(INTERACTIVE)) return;
    if (!this.started()) {
      this.begin();
      return;
    }
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    if (event.clientX - rect.left >= rect.width / 2) this.player.next();
    else this.player.prev();
  }

  protected onKeyDown(event: KeyboardEvent): void {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target as HTMLElement | null;
    if (target?.isContentEditable || target?.closest?.(TEXT_INPUT)) return;
    // a focused button handles its own Space / Enter (else one press would act twice)
    if ((event.key === ' ' || event.key === 'Enter') && target?.closest?.('button, ion-button')) return;
    const started = this.started();
    switch (event.key) {
      case 'ArrowRight':
      case ' ':
      case 'PageDown':
      case 'Enter':
        if (!started) this.begin();
        else if (event.key !== 'Enter') this.player.next();
        break;
      case 'ArrowLeft':
      case 'PageUp':
        if (!started) return;
        this.player.prev();
        break;
      case 'Home':
        if (!started) return;
        this.player.goTo(0);
        break;
      case 'p':
      case 'P':
        if (!started) return;
        this.toggleAuto();
        break;
      default:
        return; // Escape and everything else: the browser's own handling
    }
    event.preventDefault();
  }

  private send(msg: PresentationSyncMessage): void {
    this.channel?.postMessage(msg);
  }

  private onSyncMessage(data: unknown): void {
    if (!isSyncMessage(data)) return;
    if (data.type === 'hello') {
      this.send({ type: 'state', index: this.player.index(), auto: this.player.auto() });
    } else if (data.type === 'goto') {
      const valid = Number.isInteger(data.index) && data.index >= 0 && data.index < this.player.count();
      if (valid && data.index !== this.player.index()) this.player.goTo(data.index);
    }
  }

  private requestFullscreen(): void {
    const el = this.host.nativeElement;
    if (typeof document === 'undefined' || document.fullscreenElement || !el.requestFullscreen) return;
    el.requestFullscreen().catch(() => undefined); // refused (no gesture, iOS Safari): play in the page
  }
}
