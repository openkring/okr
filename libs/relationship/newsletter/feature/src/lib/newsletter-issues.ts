import { Component, computed, inject, input, resource } from '@angular/core';
import { IonIcon, IonItem, IonLabel, IonList, ModalController } from '@ionic/angular';

import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { PrettyDateTimePipe, SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, Spinner } from '@okr/shared-ui';

import { NewsletterIssue, NewsletterSubscriptionService } from '@okr/relationship-newsletter-data-access';
import { NEWSLETTER_I18N_KEYS, NewsletterI18n } from '@okr/relationship-newsletter-util';

/**
 * The past issues of one newsletter (spec 1.213 §5.3 «Letzte Versände»), newest first, read through the
 * `listNewsletterIssues` callable — so a subscriber who manages nothing sees them too. A row opens the issue in
 * `NewsletterIssueModal` (`getNewsletterIssue`), not the notice: the notice is readable by its recipients only.
 */
@Component({
  selector: 'okr-newsletter-issues',
  standalone: true,
  imports: [PrettyDateTimePipe, SvgIconPipe, Spinner, EmptyList, IonList, IonItem, IonLabel, IonIcon],
  template: `
    @if (issuesResource.isLoading()) {
      <okr-spinner />
    } @else if (issuesResource.error()) {
      <okr-empty-list [message]="i18n.issues_error()" />
    } @else if (issues().length === 0) {
      <okr-empty-list [message]="i18n.issues_empty()" />
    } @else {
      <ion-list lines="inset">
        @for (issue of issues(); track issue.key) {
          <ion-item button [detail]="false" (click)="open(issue)">
            <ion-icon slot="start" src="{{ 'email' | svgIcon }}" />
            <ion-label class="ion-text-wrap">
              <h2>{{ issue.title }}</h2>
              @if (issue.date) {
                <p>{{ issue.date | prettyDateTime }}</p>
              }
            </ion-label>
          </ion-item>
        }
      </ion-list>
    }
  `,
})
export class NewsletterIssues {
  private readonly appStore = inject(AppStore);
  private readonly subscriptionService = inject(NewsletterSubscriptionService);
  private readonly modalController = inject(ModalController);
  protected readonly i18n = inject(I18nService).translateAll(NEWSLETTER_I18N_KEYS) as NewsletterI18n;

  public readonly newsletterKey = input.required<string>();

  protected readonly issuesResource = resource({
    params: () => ({ tenantId: this.appStore.tenantId(), newsletterKey: this.newsletterKey() }),
    loader: async ({ params }): Promise<NewsletterIssue[]> => (!params.tenantId || !params.newsletterKey)
      ? []
      : this.subscriptionService.listIssues(params.tenantId, params.newsletterKey),
  });
  protected readonly issues = computed(() => this.issuesResource.hasValue() ? this.issuesResource.value() : []);

  /** Opens the issue read-only. */
  protected async open(issue: NewsletterIssue): Promise<void> {
    // loaded on demand: only a reader who opens an issue needs it
    const { NewsletterIssueModal } = await import('./newsletter-issue.modal');
    const modal = await this.modalController.create({
      component: NewsletterIssueModal,
      componentProps: { tenantId: this.appStore.tenantId(), newsletterKey: this.newsletterKey(), noticeKey: issue.key },
    });
    await modal.present();
  }
}
