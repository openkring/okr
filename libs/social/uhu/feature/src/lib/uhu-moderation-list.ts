import { Component, inject } from '@angular/core';
import { IonBackButton, IonButton, IonButtons, IonContent, IonHeader, IonItem, IonLabel, IonList, IonNote, IonTitle, IonToolbar } from '@ionic/angular';

import { UhuReportModel } from '@okr/shared-models';
import { EmptyList, Spinner } from '@okr/shared-ui';
import { UhuReportTargetView } from '@okr/social-uhu-util';

import { UhuStore } from './uhu.store';

/**
 * Moderation — route `/aoc/uhu-moderation`, operator only (spec 1.188 §16): the open reports, each with the
 * reported profile, request, rating or library entry itself, and «Ausblenden» (hide the target) and «Verwerfen» (close the
 * report). `isAdminGuard()` lets an admin in; the page is gated on `isOperator()` alone — the operator tenant does
 * not enable the UHU feature block, so the block toggle must not hide the queue.
 */
@Component({
  selector: 'okr-uhu-moderation-list',
  standalone: true,
  imports: [Spinner, EmptyList, IonHeader, IonToolbar, IonButtons, IonBackButton, IonTitle, IonContent, IonList, IonItem, IonLabel, IonNote, IonButton],
  providers: [UhuStore],
  styles: [`
    .target { margin: 8px 0; padding-left: 8px; border-left: 3px solid var(--ion-color-medium); }
  `],
  template: `
    <ion-header>
      <ion-toolbar color="secondary">
        <ion-buttons slot="start"><ion-back-button defaultHref="/aoc/ops" /></ion-buttons>
        <ion-title>{{ store.openReports().length }} {{ store.i18n.moderation_title() }}</ion-title>
      </ion-toolbar>
    </ion-header>
    <ion-content>
      @if (!store.isOperator()) {
        <okr-empty-list [message]="store.i18n.moderation_only_operator()" />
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
                @let view = store.reportTargets()[report.okey];
                <div class="target">
                  <h3>{{ targetLabel(report) }}@if (view?.found && view?.title) { : {{ view?.title }} }</h3>
                  @if (view === undefined) {
                    <okr-spinner />
                  } @else if (!view.found) {
                    <p>{{ store.i18n.target_missing() }}</p>
                  } @else {
                    @if (view.stars > 0) { <p>{{ starsLabel(view) }}</p> }
                    @if (view.text) { <p>{{ view.text }}</p> }
                    @if (view.isHidden) { <ion-note>{{ store.i18n.target_hidden() }}</ion-note> }
                  }
                </div>
                <ion-note>{{ report.createdAt }}</ion-note>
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

  protected targetLabel(report: UhuReportModel): string {
    const i18n = this.store.i18n;
    switch (report.target) {
      case 'helper': return i18n.target_helper();
      case 'request': return i18n.target_request();
      case 'entry': return i18n.target_entry();
      default: return i18n.target_rating();
    }
  }

  protected starsLabel(view: UhuReportTargetView): string {
    return '★'.repeat(view.stars) + '☆'.repeat(Math.max(0, 5 - view.stars));
  }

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
