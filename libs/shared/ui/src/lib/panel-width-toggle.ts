import { isPlatformBrowser } from '@angular/common';
import { Component, computed, inject, Injectable, input, PLATFORM_ID, signal } from '@angular/core';
import { IonButton, IonIcon } from '@ionic/angular';

import { SvgIconPipe } from '@okr/shared-pipes';

const STORAGE_KEY = 'okr.editorPanelWide';

/**
 * Whether the settings panel of the block editors (hero, button, table, article …) is drawn at half the width instead of its
 * narrow default. One value for all of them, kept in the browser between visits: whoever likes the wide panel gets it in every editor.
 * Only the side-by-side layout reads it; below 1024px the panel sits under the canvas at full width anyway.
 */
@Injectable({ providedIn: 'root' })
export class EditorPanelWidth {
  private readonly isBrowser = isPlatformBrowser(inject(PLATFORM_ID));
  private readonly state = signal(this.read());
  public readonly wide = this.state.asReadonly();

  public toggle(): void {
    const next = !this.state();
    this.state.set(next);
    if (!this.isBrowser) return;
    try { localStorage.setItem(STORAGE_KEY, next ? '1' : '0'); } catch { /* private mode: the choice lasts this visit */ }
  }

  private read(): boolean {
    if (!this.isBrowser) return false;
    try { return localStorage.getItem(STORAGE_KEY) === '1'; } catch { return false; }
  }
}

/**
 * The toggle at the top right of a block editor that widens its settings panel to half the width and back (`EditorPanelWidth`).
 * The chevrons are turned 90 degrees, so they point left (widen) and right (narrow). Hidden below 1024px, where the panel is full width.
 */
@Component({
  selector: 'okr-panel-width-toggle',
  standalone: true,
  imports: [SvgIconPipe, IonButton, IonIcon],
  styles: [`
    :host { display: contents; }
    ion-button { flex: none; margin: 0 0 0 auto; }
    ion-icon { transform: rotate(90deg); }
    @media (width < 1024px) { ion-button { display: none; } }
  `],
  template: `
    <ion-button fill="clear" size="small" [title]="label()" [attr.aria-label]="label()" [attr.aria-pressed]="panel.wide()" (click)="panel.toggle()">
      <ion-icon slot="icon-only" src="{{ (panel.wide() ? 'chevron-collapse' : 'chevron-expand') | svgIcon }}" aria-hidden="true" />
    </ion-button>
  `,
})
export class PanelWidthToggle {
  protected readonly panel = inject(EditorPanelWidth);

  // inputs
  /** what a click does while the panel is narrow / wide */
  public readonly widenLabel = input.required<string>();
  public readonly narrowLabel = input.required<string>();

  protected readonly label = computed(() => this.panel.wide() ? this.narrowLabel() : this.widenLabel());
}
