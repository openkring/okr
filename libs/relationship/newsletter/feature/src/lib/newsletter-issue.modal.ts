import { Component, computed, inject, input, resource } from '@angular/core';
import { IonCard, IonCardContent, IonCardHeader, IonCardSubtitle, IonCardTitle, IonContent } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { EmptyList, Header, Spinner } from '@okr/shared-ui';
import { prettyFormatDateTime } from '@okr/shared-util-core';

import { NewsletterIssueContent, NewsletterSubscriptionService } from '@okr/relationship-newsletter-data-access';
import { NEWSLETTER_I18N_KEYS, NewsletterI18n } from '@okr/relationship-newsletter-util';

/**
 * One past issue of a newsletter, read-only (spec 1.213 §5.3 «Letzte Versände»). Loaded through the
 * `getNewsletterIssue` callable, so a subscriber also reads an issue sent before they subscribed — the notice
 * itself is readable by its recipients only. Shows subject, send time and the body as the notice page draws it.
 */
@Component({
  selector: 'okr-newsletter-issue-modal',
  standalone: true,
  imports: [Header, Spinner, EmptyList, IonContent, IonCard, IonCardHeader, IonCardTitle, IonCardSubtitle, IonCardContent],
  styles: [`
    @media (width <= 600px) { ion-card { margin: 5px; } }
    .body { line-height: 1.5; }
  `],
  template: `
    <okr-header [i18n]="{ title: title() }" [isModal]="true" />
    <ion-content class="ion-no-padding">
      @if (issueResource.isLoading()) {
        <okr-spinner />
      } @else if (issue(); as issue) {
        <ion-card>
          <ion-card-header>
            <ion-card-title>{{ issue.subject }}</ion-card-title>
            @if (sentAt()) {
              <ion-card-subtitle>{{ sentAt() }}</ion-card-subtitle>
            }
          </ion-card-header>
          <ion-card-content>
            <div class="body" [innerHTML]="issue.body"></div>
          </ion-card-content>
        </ion-card>
      } @else {
        <okr-empty-list [message]="i18n.issue_error()" />
      }
    </ion-content>
  `,
})
export class NewsletterIssueModal {
  private readonly subscriptionService = inject(NewsletterSubscriptionService);
  protected readonly i18n = inject(I18nService).translateAll(NEWSLETTER_I18N_KEYS) as NewsletterI18n;

  // inputs (componentProps)
  public readonly tenantId = input.required<string>();
  public readonly newsletterKey = input.required<string>();
  public readonly noticeKey = input.required<string>();

  protected readonly issueResource = resource({
    params: () => ({ tenantId: this.tenantId(), newsletterKey: this.newsletterKey(), noticeKey: this.noticeKey() }),
    loader: async ({ params }): Promise<NewsletterIssueContent> =>
      this.subscriptionService.getIssue(params.tenantId, params.newsletterKey, params.noticeKey),
  });
  /** undefined while loading and when the callable refused (not-found, permission-denied) → the error state */
  protected readonly issue = computed(() => this.issueResource.hasValue() ? this.issueResource.value() : undefined);
  protected readonly title = computed(() => this.issue()?.subject || this.i18n.issues());
  protected readonly sentAt = computed(() => prettyFormatDateTime(this.issue()?.sentAt));
}
