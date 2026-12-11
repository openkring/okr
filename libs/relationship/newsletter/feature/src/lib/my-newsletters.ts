import { Component, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { rxResource } from '@angular/core/rxjs-interop';
import { IonAccordion, IonButton, IonIcon, IonItem, IonLabel, IonList } from '@ionic/angular';
import { catchError, of } from 'rxjs';

import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { NewsletterSubscriptionModel } from '@okr/shared-models';
import { PrettyDatePipe, SvgIconPipe } from '@okr/shared-pipes';
import { AppNavigationService, navigateByUrl } from '@okr/shared-util-angular';
import { fill } from '@okr/shared-util-core';
import { FeatureStore } from '@okr/tenant-feature';
import { NewsletterSubscriptionService } from '@okr/relationship-newsletter-data-access';
import { activeSubscribers, NEWSLETTER_I18N_KEYS, NewsletterI18n } from '@okr/relationship-newsletter-util';

/**
 * The profile accordion «Newsletter» (spec 1.169 §5.9): the newsletters the current user is subscribed
 * to, each with its since-date and an «Abbestellen» button, and as last row a link to the «Newsletter» menu page
 * (spec 1.213 §5.3) — shown also without any subscription, as the way to find one. Hidden entirely only while the
 * user holds no active subscription AND the `newsletter` block is off for the tenant.
 */
@Component({
  selector: 'okr-my-newsletters',
  standalone: true,
  imports: [PrettyDatePipe, SvgIconPipe, IonAccordion, IonItem, IonLabel, IonList, IonButton, IonIcon],
  template: `
    @if (subscriptions().length > 0 || menuEnabled()) {
      <ion-accordion value="newsletters">
        <ion-item slot="header" color="light">
          <ion-label>{{ i18n.my_title() }}</ion-label>
        </ion-item>
        <div slot="content">
          <ion-list lines="inset">
            @for (subscription of subscriptions(); track subscription.okey) {
              <ion-item>
                <ion-label>
                  <h2>{{ subscription.groupName }}</h2>
                  @if (subscription.dateOfEntry) {
                    <p>{{ i18n.since() }} {{ subscription.dateOfEntry | prettyDate }}</p>
                  }
                </ion-label>
                <ion-button slot="end" fill="outline" size="small" [disabled]="busy()" (click)="leave(subscription)">
                  {{ i18n.leave() }}
                </ion-button>
              </ion-item>
            }
            <!-- the «Newsletter» menu page (spec 1.213 §5.3): every newsletter to subscribe to and the past issues -->
            @if (menuEnabled()) {
              <ion-item button [detail]="true" (click)="openMenu()">
                <ion-icon slot="start" src="{{ 'email' | svgIcon }}" />
                <ion-label>{{ i18n.all_newsletters() }}</ion-label>
              </ion-item>
            }
          </ion-list>
        </div>
      </ion-accordion>
    }
  `,
})
export class MyNewsletters {
  private readonly appStore = inject(AppStore);
  private readonly featureStore = inject(FeatureStore);
  private readonly subscriptionService = inject(NewsletterSubscriptionService);
  private readonly appNavigationService = inject(AppNavigationService);
  private readonly router = inject(Router);
  protected readonly i18n = inject(I18nService).translateAll(NEWSLETTER_I18N_KEYS) as NewsletterI18n;

  protected readonly busy = signal(false);
  /**
   * The page exists only while the `newsletter` block is effective for the tenant (spec 1.213 §5.9) — the same
   * answer the route guard and the menu use, so a legacy tenant without `enabledFeatures` has it on.
   */
  protected readonly menuEnabled = computed(() => this.featureStore.isEnabled()('newsletter'));
  protected readonly personKey = computed(() => this.appStore.currentUser()?.personKey ?? '');

  private readonly resource = rxResource<NewsletterSubscriptionModel[], { tenantId: string; personKey: string }>({
    params: () => ({ tenantId: this.appStore.tenantId(), personKey: this.personKey() }),
    stream: ({ params }) => params.personKey === ''
      ? of([])
      : this.subscriptionService.listMine(params.tenantId, params.personKey).pipe(catchError(() => of([]))),
  });
  protected readonly subscriptions = computed(() => this.resource.hasValue() ? activeSubscribers(this.resource.value()) : []);

  /** Opens the «Newsletter» page; «back» returns to the profile. */
  protected async openMenu(): Promise<void> {
    const url = '/newsletter';
    this.appNavigationService.resetLinkHistory(this.router.url);
    this.appNavigationService.pushLink(url);
    await navigateByUrl(this.router, url);
  }

  protected async leave(subscription: NewsletterSubscriptionModel): Promise<void> {
    this.busy.set(true);
    try {
      await this.subscriptionService.leaveWithConfirm(this.appStore.tenantId(), subscription.okey, {
        confirm: fill(this.i18n.leave_confirm(), { name: subscription.groupName }),
        ok: this.i18n.leave(),
        cancel: this.i18n.cancel(),
        done: this.i18n.leave_done(),
        error: this.i18n.leave_error(),
      });
    } finally {
      this.busy.set(false);
    }
  }
}
