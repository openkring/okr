import { Component, computed, inject, input } from '@angular/core';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import { IonContent } from '@ionic/angular';

import { Header } from '@okr/shared-ui';

/**
 * Read-only viewer for an offline copy on the device: PDF in an iframe, image in an img.
 * No data entry, so no form / change-confirmation. Opened from DocumentStore.openDocument() via
 * a dynamic import; `src` is the Capacitor.convertFileSrc() URL of the local file.
 */
@Component({
  selector: 'okr-offline-document-viewer-modal',
  standalone: true,
  imports: [Header, IonContent],
  template: `
    <okr-header [i18n]="{ title: title() }" [isModal]="true" />
    <ion-content [scrollY]="false">
      @if (kind() === 'pdf') {
        <iframe [src]="frameSrc()" [title]="title()" style="width:100%;height:100%;border:0;"></iframe>
      } @else {
        <img [src]="src()" [alt]="title()" style="width:100%;height:100%;object-fit:contain;" />
      }
    </ion-content>
  `
})
export class OfflineDocumentViewerModal {
  private readonly sanitizer = inject(DomSanitizer);

  public readonly title = input.required<string>();
  public readonly src = input.required<string>();
  public readonly kind = input.required<'pdf' | 'image'>();

  protected readonly frameSrc = computed<SafeResourceUrl>(() => this.sanitizer.bypassSecurityTrustResourceUrl(this.src()));
}
