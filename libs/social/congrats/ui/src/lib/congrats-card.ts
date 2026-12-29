import { Component, computed, inject, input } from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';

/**
 * Shows a card (`buildCardHtml`). The frame has no `allow-same-origin`: whatever an uploaded animation does, it reaches
 * neither the app nor its data. That is also why its HTML may be trusted here.
 */
@Component({
  selector: 'okr-congrats-card',
  standalone: true,
  styles: [`
    :host { display: block; height: 100%; }
    iframe { display: block; width: 100%; height: 100%; border: 0; }
  `],
  template: `
    <iframe sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox" allow="autoplay"
      [title]="title()" [srcdoc]="document()"></iframe>
  `,
})
export class CongratsCard {
  private readonly sanitizer = inject(DomSanitizer);

  public readonly html = input.required<string>();
  public readonly title = input('');

  protected readonly document = computed(() => this.sanitizer.bypassSecurityTrustHtml(this.html()));
}
