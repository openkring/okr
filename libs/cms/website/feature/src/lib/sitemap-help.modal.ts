import { Component, Signal, computed, input } from '@angular/core';
import { IonCol, IonContent, IonGrid, IonItem, IonLabel, IonList, IonListHeader, IonRow } from '@ionic/angular';

import { Header } from '@okr/shared-ui';
import { PageI18n } from '@okr/cms-page-util';
import { WebsiteI18n } from '@okr/cms-website-util';

interface HelpType { dot: string; label: Signal<string>; content: Signal<string> }

/**
 * Help of the sitemap page (spec 1.185 §6): one section per target. «App» carries the texts of the former
 * graph help (node types and how to work with the tree), «Website» the website navigation (shown only when
 * the tenant has a website). Receives the already-resolved i18n signals of both stores (no own store).
 */
@Component({
  selector: 'okr-sitemap-help-modal',
  standalone: true,
  imports: [
    Header,
    IonContent, IonList, IonListHeader, IonItem, IonLabel, IonGrid, IonRow, IonCol,
  ],
  styles: [`
    .intro { padding: 12px 16px; }
    .type-item { display: flex; align-items: flex-start; gap: 8px; }
    .legend-dot { width: 12px; height: 12px; border-radius: 50%; flex-shrink: 0; margin-top: 5px; }
    .dot-menu     { background: var(--ion-color-primary); }
    .dot-navigate { background: var(--ion-color-secondary); }
    .dot-browse   { background: var(--ion-color-tertiary); }
    .dot-page     { background: var(--ion-color-success); }
    .dot-section  { background: var(--ion-color-warning); }
    .dot-neutral  { background: var(--ion-color-medium); }
    .target       { font-size: 1.4rem; font-weight: bold; }
    .subtitle     { font-size: 1.2rem; font-weight: bold; }
  `],
  template: `
    <okr-header [i18n]="{ title: pageI18n().graph_help_title() }" [isModal]="true" />
    <ion-content>
      <p class="intro ion-text-wrap">{{ pageI18n().graph_help_intro() }}</p>
      <p class="intro ion-text-wrap">{{ i18n().sitemap_help_levels() }}</p>

      <!-- App -->
      <ion-list lines="none">
        <ion-list-header><ion-label class="target">{{ i18n().sitemap_target_app() }}</ion-label></ion-list-header>
        <ion-item><ion-label class="ion-text-wrap">{{ i18n().sitemap_help_app_reorder() }}</ion-label></ion-item>
      </ion-list>
      <ion-grid>
        <ion-row>
          <ion-col size="12" class="ion-text-wrap">
            <ion-label class="subtitle">{{ pageI18n().graph_help_types_title() }}</ion-label>
          </ion-col>
        </ion-row>
        @for (type of types(); track $index) {
          <ion-row>
            <ion-col size="3">
              <div class="type-item">
                <div class="legend-dot {{ type.dot }}"></div>
                <ion-label>{{ type.label() }}</ion-label>
              </div>
            </ion-col>
            <ion-col size="9">
              <ion-label>{{ type.content() }}</ion-label>
            </ion-col>
          </ion-row>
        }
      </ion-grid>
      <ion-list lines="none">
        <ion-list-header><ion-label class="subtitle">{{ pageI18n().graph_help_usage_title() }}</ion-label></ion-list-header>
        <ion-item><ion-label class="ion-text-wrap">{{ pageI18n().graph_help_usage_expand() }}</ion-label></ion-item>
        <ion-item><ion-label class="ion-text-wrap">{{ pageI18n().graph_help_usage_label() }}</ion-label></ion-item>
        <ion-item><ion-label class="ion-text-wrap">{{ pageI18n().graph_help_usage_edit() }}</ion-label></ion-item>
        <ion-item><ion-label class="ion-text-wrap">{{ pageI18n().graph_help_usage_export() }}</ion-label></ion-item>
        <ion-item><ion-label class="ion-text-wrap">{{ pageI18n().graph_help_usage_roles() }}</ion-label></ion-item>
      </ion-list>

      <!-- Website -->
      @if (showWebsite()) {
        <ion-list lines="none">
          <ion-list-header><ion-label class="target">{{ i18n().sitemap_target_web() }}</ion-label></ion-list-header>
          <ion-item><ion-label class="ion-text-wrap">{{ i18n().sitemap_help_web_intro() }}</ion-label></ion-item>
          <ion-item><ion-label class="ion-text-wrap">{{ i18n().sitemap_help_web_reorder() }}</ion-label></ion-item>
          <ion-item><ion-label class="ion-text-wrap">{{ i18n().sitemap_help_web_actions() }}</ion-label></ion-item>
          <ion-item><ion-label class="ion-text-wrap">{{ i18n().sitemap_help_web_publish() }}</ion-label></ion-item>
        </ion-list>
      }
    </ion-content>
  `,
})
export class SitemapHelpModal {
  /** the graph help texts (`PageStore.i18n`) */
  public readonly pageI18n = input.required<PageI18n>();
  /** the sitemap and website help texts (`WebsiteSitemapStore.i18n`) */
  public readonly i18n = input.required<WebsiteI18n>();
  /** the tenant has a website: show its section */
  public readonly showWebsite = input(false);

  protected readonly types = computed((): HelpType[] => {
    const t = this.pageI18n();
    return [
      { dot: 'dot-menu',     label: t.graph_help_type_main_label,     content: t.graph_help_type_main_content },
      { dot: 'dot-menu',     label: t.graph_help_type_sub_label,      content: t.graph_help_type_sub_content },
      { dot: 'dot-navigate', label: t.graph_help_type_navigate_label, content: t.graph_help_type_navigate_content },
      { dot: 'dot-browse',   label: t.graph_help_type_browse_label,   content: t.graph_help_type_browse_content },
      { dot: 'dot-neutral',  label: t.graph_help_type_context_label,  content: t.graph_help_type_context_content },
      { dot: 'dot-neutral',  label: t.graph_help_type_call_label,     content: t.graph_help_type_call_content },
      { dot: 'dot-neutral',  label: t.graph_help_type_divider_label,  content: t.graph_help_type_divider_content },
      { dot: 'dot-page',     label: t.graph_help_type_page_label,     content: t.graph_help_type_page_content },
      { dot: 'dot-section',  label: t.graph_help_type_section_label,  content: t.graph_help_type_section_content },
    ];
  });
}
