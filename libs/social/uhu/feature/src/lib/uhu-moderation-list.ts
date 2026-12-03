import { Component, inject } from '@angular/core';
import { IonBackButton, IonButton, IonButtons, IonContent, IonHeader, IonItem, IonLabel, IonList, IonNote, IonTitle, IonToolbar } from '@ionic/angular';

import { UhuReportModel } from '@okr/shared-models';
import { EmptyList, Spinner } from '@okr/shared-ui';

import { UhuStore } from './uhu.store';

/**
 * Moderation — route `uhu/moderation`, operator only (spec 1.188 §16): the open reports with «Ausblenden»
 * (hide the target) and «Verwerfen» (close the report). The route guard comes with the menu; the page also
 * shows no action to anyone else.
 */
@Component({
  selector: 'okr-uhu-moderation-list',
  standalone: true,
  imports: [Spinner, EmptyList, IonHeader, IonToolbar, IonButtons, IonBackButton, IonTitle, IonContent, IonList, IonItem, IonLabel, IonNote, IonButton],
  providers: [UhuStore],
  template: `
    <ion-header>
      <ion-toolbar color="secondary">
        <ion-buttons slot="start"><ion-back-button defaultHref="/private/uhu" /></ion-buttons>
        <ion-title>{{ store.openReports().length }} {{ store.i18n.moderation_title() }}</ion-title>
      </ion-toolbar>
    </ion-header>
    <ion-content>
      @if (!store.enabled() || !store.isOperator()) {
        <okr-empty-list [message]="store.i18n.not_enabled()" />
      } @else if (store.openReportsResource.isLoading() && store.openReportsResource.value() === undefined) {
        <okr-spinner />
      } @else if (store.openReports().length === 0) {
        <okr-empty-list [message]="store.i18n.empty_reports()" />
      } @else {
        <ion-list lines="inset">
          @for (report of store.openReports(); track report.okey) {
            <ion-item>
              <ion-label class="ion-text-wrap">
                <h2>{{ reasonLabel(report) }}</h2>
                @if (report.text) { <p>{{ report.text }}</p> }
                <ion-note>{{ report.target }} · {{ report.targetKey }} · {{ report.createdAt }}</ion-note>
              </ion-label>
              <ion-button slot="end" fill="outline" (click)="store.moderate(report, 'hide')">{{ store.i18n.action_hide() }}</ion-button>
              <ion-button slot="end" fill="clear" (click)="store.moderate(report, 'dismiss')">{{ store.i18n.action_dismiss() }}</ion-button>
            </ion-item>
          }
        </ion-list>
      }
    </ion-content>
  `,
})
export class UhuModerationList {
  protected readonly store = inject(UhuStore);

  protected reasonLabel(report: UhuReportModel): string {
    const i18n = this.store.i18n;
    switch (report.reason) {
      case 'spam': return i18n.report_reason_spam();
      case 'rude': return i18n.report_reason_rude();
      case 'wrong': return i18n.report_reason_wrong();
      default: return i18n.report_reason_other();
    }
  }
}
