import { isPlatformBrowser } from '@angular/common';
import { Component, computed, DestroyRef, effect, inject, input, PLATFORM_ID, signal, ViewEncapsulation } from '@angular/core';
import { IonButton, IonButtons, IonHeader, IonIcon, IonTitle, IonToggle, IonToolbar } from '@ionic/angular';

import { SvgIconPipe } from '@okr/shared-pipes';
import { AppNavigationService } from '@okr/shared-util-angular';

import { PresentationCanvas } from '@okr/instruments-presentation-ui';
import { cameraForRect, effectiveStops, stopRect } from '@okr/instruments-presentation-util';

import { PresentationSectionItem } from './presentation-section-item';
import { PresentationStore } from './presentation.store';

/** Fixed canvas size of one printed page; the page scales it down to the paper. */
const PAGE_W = 1600;
const PAGE_H = 900;

/**
 * Print page (`/presentation/print/:presentationKey?notes=1`): one `.page` per stop, each a fixed
 * 1600×900 view canvas at the stop's camera, with the stop's notes below when switched on. The browser's
 * print dialog turns it into a PDF (`@page` A4 landscape, one stop per sheet). Videos show their first
 * frame (nothing is `active`). Notes are a presenter tool: only editors get the toggle and the notes;
 * `?notes=1` is the toggle's initial value.
 *
 * The canvas always measures 1600×900 (CSS transforms do not change `clientWidth`), the frame around it
 * is scaled with `transform: scale()` — 0.5 on screen, 0.65 on paper (1040px ≈ 275mm).
 */
@Component({
  selector: 'okr-presentation-print-page',
  standalone: true,
  providers: [PresentationStore],
  imports: [SvgIconPipe, PresentationCanvas, PresentationSectionItem, IonHeader, IonToolbar, IonButtons, IonButton, IonIcon, IonTitle, IonToggle],
  encapsulation: ViewEncapsulation.None, // the print rules must reach html/body/ion-app
  styles: [`
    okr-presentation-print-page { display: block; position: absolute; inset: 0; overflow: auto; background: #fff; color: #000; }
    okr-presentation-print-page .pages { display: flex; flex-direction: column; align-items: center; gap: 24px; padding: 16px; }
    okr-presentation-print-page .page { --s: .5; width: calc(var(--s) * 1600px); }
    okr-presentation-print-page .frame { width: calc(var(--s) * 1600px); height: calc(var(--s) * 900px); overflow: hidden;
      position: relative; border: 1px solid #ccc; box-sizing: content-box; }
    okr-presentation-print-page .slide { position: absolute; top: 0; left: 0; width: 1600px; height: 900px;
      transform: scale(var(--s)); transform-origin: top left; }
    okr-presentation-print-page .notes { margin: 6px 0 0; white-space: pre-wrap; font-size: .9rem; max-height: 6.5em; overflow: hidden; }
    okr-presentation-print-page .toggle { padding-inline: 8px; }
    @page { size: A4 landscape; margin: 10mm; }
    @media print {
      html.okr-presentation-printing, html.okr-presentation-printing body, html.okr-presentation-printing ion-app,
      html.okr-presentation-printing ion-router-outlet, html.okr-presentation-printing .ion-page { position: static !important; display: block !important;
        overflow: visible !important; height: auto !important; contain: none !important; transform: none !important; }
      okr-presentation-print-page { position: static; overflow: visible; }
      okr-presentation-print-page ion-header { display: none !important; }
      okr-presentation-print-page .pages { display: block; padding: 0; }
      okr-presentation-print-page .page { --s: .65; break-after: page; break-inside: avoid; margin: 0 auto; }
      okr-presentation-print-page .page:last-child { break-after: auto; }
      okr-presentation-print-page .frame { border: 0; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    }
  `],
  template: `
    <ion-header>
      <ion-toolbar color="secondary">
        <ion-buttons slot="start">
          <ion-button (click)="close()" [title]="store.i18n.exit()">
            <ion-icon slot="icon-only" src="{{ 'close' | svgIcon }}" />
          </ion-button>
        </ion-buttons>
        <ion-title>{{ presentation()?.name || store.i18n.presentation() }}</ion-title>
        <ion-buttons slot="end">
          @if (store.canEdit()) {
            <ion-toggle class="toggle" [checked]="showNotes()" (ionChange)="showNotesOverride.set($event.detail.checked)">
              {{ store.i18n.printNotes() }}
            </ion-toggle>
          }
          <ion-button (click)="print()" [disabled]="pages().length === 0">
            <ion-icon slot="start" src="{{ 'download' | svgIcon }}" />{{ store.i18n.print() }}
          </ion-button>
        </ion-buttons>
      </ion-toolbar>
    </ion-header>

    @if (presentation(); as p) {
      <div class="pages">
        @for (page of pages(); track page.key) {
          <section class="page">
            <div class="frame">
              <div class="slide">
                <okr-presentation-canvas [items]="p.items" [camera]="page.camera" [background]="p.background"
                  [itemTemplate]="sectionTemplate" [i18n]="store.i18n" />
              </div>
            </div>
            @if (showNotes() && page.notes) {
              <p class="notes">{{ page.notes }}</p>
            }
          </section>
        }
      </div>
    }

    <ng-template #sectionTemplate let-item>
      <okr-presentation-section-item [sectionKey]="item.refKey" [i18n]="store.i18n" [currentUser]="store.currentUser()" />
    </ng-template>
  `,
})
export class PresentationPrintPage {
  protected readonly store = inject(PresentationStore);
  private readonly appNavigationService = inject(AppNavigationService);
  private readonly isBrowser = isPlatformBrowser(inject(PLATFORM_ID));
  private readonly destroyRef = inject(DestroyRef);

  /** Route param, bound by withComponentInputBinding(). */
  public readonly presentationKey = input('');
  /** Query param `?notes=1`: the toggle's initial value. Unbound → undefined. */
  public readonly notes = input<string | undefined>(undefined);

  protected readonly showNotesOverride = signal<boolean | undefined>(undefined);
  protected readonly showNotes = computed(() => this.store.canEdit() && (this.showNotesOverride() ?? this.notes() === '1'));

  protected readonly presentation = computed(() =>
    this.store.presentationResource.hasValue() ? this.store.presentation() : undefined);

  protected readonly pages = computed(() => {
    const p = this.presentation();
    if (!p) return [];
    return effectiveStops(p).map(stop => ({
      key: stop.key,
      camera: cameraForRect(stopRect(stop, p), PAGE_W, PAGE_H),
      notes: stop.notes?.trim() ?? '',
    }));
  });

  constructor() {
    effect(() => {
      const key = this.presentationKey();
      if (key) this.store.setPresentationKey(key);
    });
    // the global print rules apply only while this page is the active one
    this.setPrinting(true);
    this.destroyRef.onDestroy(() => this.setPrinting(false));
  }

  /** Ionic lifecycle: the page is shown again from the stack. */
  public ionViewWillEnter(): void {
    this.setPrinting(true);
  }

  /** Ionic lifecycle: the page stays alive, hidden, behind the next one. */
  public ionViewWillLeave(): void {
    this.setPrinting(false);
  }

  private setPrinting(on: boolean): void {
    if (!this.isBrowser) return;
    document.documentElement.classList.toggle('okr-presentation-printing', on);
  }

  protected print(): void {
    if (this.isBrowser) window.print();
  }

  protected close(): void {
    this.appNavigationService.back();
  }
}
