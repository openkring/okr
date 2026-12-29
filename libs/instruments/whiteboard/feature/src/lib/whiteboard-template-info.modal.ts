import { Component, computed, inject, input } from '@angular/core';
import { IonContent } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { Header } from '@okr/shared-ui';

import { getTemplateTextKeys, WHITEBOARD_TEMPLATES, WhiteboardTemplate } from '@okr/instruments-whiteboard-util';

/** Explains a whiteboard template: what it is for and what belongs into each of its fields. Read-only. */
@Component({
  selector: 'okr-whiteboard-template-info-modal',
  standalone: true,
  imports: [Header, IonContent],
  styles: [`
    p { margin: 0 0 16px; }
    .entry { display: flex; align-items: center; gap: 16px; padding: 12px 16px; margin-bottom: 12px; border-radius: 8px; line-height: 1.4; }
    .symbol { font-size: 36px; }
    strong { display: block; }
  `],
  template: `
    <okr-header [i18n]="{ title: title() }" [isModal]="true" />
    <ion-content class="ion-padding">
      <p>{{ description() }}</p>
      @for (entry of entries(); track entry.id) {
        <div class="entry" [style.background]="entry.background">
          @if (entry.symbol) { <span class="symbol" aria-hidden="true">{{ entry.symbol }}</span> }
          <div><strong>{{ entry.title }}</strong>{{ entry.text }}</div>
        </div>
      }
    </ion-content>
  `,
})
export class WhiteboardTemplateInfoModal {
  private readonly i18nService = inject(I18nService);
  private readonly names = this.i18nService.translateAll(Object.fromEntries(WHITEBOARD_TEMPLATES.map(t => [t.key, t.labelKey])));
  private readonly descriptions = this.i18nService.translateAll(Object.fromEntries(WHITEBOARD_TEMPLATES.map(t => [t.key, t.descriptionKey])));
  private readonly texts = this.i18nService.translateAll(getTemplateTextKeys());

  public readonly template = input.required<WhiteboardTemplate>();

  protected readonly title = computed(() => this.names[this.template().key]());
  protected readonly description = computed(() => this.descriptions[this.template().key]());
  protected readonly entries = computed(() => this.template().zones.filter(zone => zone.hintKey).map(zone => ({
    id: zone.id,
    symbol: zone.symbol ?? '',
    title: this.texts[zone.id](),
    text: this.texts[zone.id + '.hint'](),
    background: `color-mix(in srgb, ${zone.color || 'var(--ion-color-medium)'} 12%, transparent)`,
  })));
}
