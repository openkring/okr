import { Component, input } from '@angular/core';
import { SafeHtml } from '@angular/platform-browser';
import { IonContent } from '@ionic/angular';

import { Header } from '@okr/shared-ui';

/**
 * The notice as a guest gets it (1.234), rendered by the server, in a sandboxed frame: no scripts, no same origin, so the
 * mail is shown and never run. Opened with `modal-wide` and `modal-fixed-height`.
 */
@Component({
  selector: 'okr-notice-preview-modal',
  standalone: true,
  imports: [Header, IonContent],
  styles: [`
    iframe { display: block; width: 100%; height: 100%; border: 0; background: #fff; }
  `],
  template: `
    <okr-header [i18n]="{ title: title() }" [isModal]="true" />
    <ion-content [scrollY]="false">
      <iframe sandbox="" [srcdoc]="html()" [title]="title()"></iframe>
    </ion-content>
  `,
})
export class NoticePreviewModal {
  public readonly html = input.required<SafeHtml>();
  public readonly title = input('');
}
