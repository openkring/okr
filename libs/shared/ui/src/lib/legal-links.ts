import { Component, input } from '@angular/core';

import { KRING_IMPRINT_URL, KRING_PRIVACY_URL, KRING_TERMS_URL } from '@okr/shared-constants';

export interface LegalLinksI18n {
  privacy: string;
  terms: string;
  imprint: string;
}

/** Links to the Kring platform's privacy policy, terms of use and imprint. In the native app they open in the browser. */
@Component({
  selector: 'okr-legal-links',
  standalone: true,
  styles: [`
    nav { display: flex; flex-wrap: wrap; justify-content: center; gap: 4px 16px; padding: 8px 16px; font-size: 0.875rem; }
    a { color: var(--ion-color-primary); padding: 6px 0; }
  `],
  template: `
    <nav>
      <a [href]="privacyUrl" target="_blank" rel="noopener">{{ i18n().privacy }}</a>
      <a [href]="termsUrl" target="_blank" rel="noopener">{{ i18n().terms }}</a>
      <a [href]="imprintUrl" target="_blank" rel="noopener">{{ i18n().imprint }}</a>
    </nav>
  `,
})
export class LegalLinks {
  public readonly i18n = input.required<LegalLinksI18n>();

  protected readonly privacyUrl = KRING_PRIVACY_URL;
  protected readonly termsUrl = KRING_TERMS_URL;
  protected readonly imprintUrl = KRING_IMPRINT_URL;
}
