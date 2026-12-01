// libs/finance/collection/ui/src/lib/credit-help.modal.ts
import { Component, computed, input } from '@angular/core';
import { IonContent, IonItem, IonLabel, IonList } from '@ionic/angular';

import { Header } from '@okr/shared-ui';
import { CollectionI18n } from '@okr/finance-collection-util';

/**
 * The (i) button in `/billing`'s header: explains the prepaid credit (Guthaben) to a tenant admin — the split between
 * the monthly invoice (Abo, options) and per-order cost paid in advance from the credit, why it is prepaid, topping
 * up (online at once, QR bill once the payment arrives), automatic top-up (switched off after a declined charge),
 * the quote-then-deduct flow with its reversal, the monthly invoice showing those costs as already settled, and the
 * movements list. Spec: `planning/specs/2026-11-09-stripe-tenant-billing-design.md` §7.8.
 *
 * Purely informational — read-only, no writing action lives in this modal. It is not a form, so it carries no
 * `okr-change-confirmation`; the header's own close button closes it.
 */
@Component({
  selector: 'okr-credit-help-modal',
  standalone: true,
  imports: [Header, IonContent, IonList, IonItem, IonLabel],
  template: `
    <okr-header [i18n]="{ title: i18n().credit_help_title() }" [isModal]="true" />
    <ion-content>
      <ion-list>
        @for (section of sections(); track section.title) {
          <ion-item lines="none">
            <ion-label class="ion-text-wrap">
              <h3>{{ section.title }}</h3>
              <p>{{ section.text }}</p>
            </ion-label>
          </ion-item>
        }
      </ion-list>
    </ion-content>
  `,
})
export class CreditHelpModal {
  public readonly i18n = input.required<CollectionI18n>();

  protected readonly sections = computed(() => {
    const t = this.i18n();
    return [
      { title: t.credit_help_costs_title(), text: t.credit_help_costs() },
      { title: t.credit_help_why_title(), text: t.credit_help_why() },
      { title: t.credit_help_topup_title(), text: t.credit_help_topup() },
      { title: t.credit_help_auto_title(), text: t.credit_help_auto() },
      { title: t.credit_help_deduction_title(), text: t.credit_help_deduction() },
      { title: t.credit_help_invoice_title(), text: t.credit_help_invoice() },
      { title: t.credit_help_entries_title(), text: t.credit_help_entries() },
    ];
  });
}
