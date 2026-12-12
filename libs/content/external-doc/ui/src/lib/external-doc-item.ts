import { Component, computed, input, output } from '@angular/core';
import { IonChip, IonIcon, IonItem, IonLabel } from '@ionic/angular';

import { ExternalDocI18n, ExternalDocState } from '@okr/content-external-doc-util';
import { ExternalDocModel } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { fill, prettyFormatDateTime } from '@okr/shared-util-core';

const STATE_COLOR: Record<ExternalDocState, string> = {
  ok: 'success',
  pending: 'medium',
  error: 'danger',
  gone: 'warning',
  reconnect: 'warning',
};

/** One linked Google document: title, folder, last import and a state chip. Tapping it asks for the actions. */
@Component({
  selector: 'okr-external-doc-item',
  standalone: true,
  imports: [SvgIconPipe, IonItem, IonIcon, IonLabel, IonChip],
  styles: [`ion-chip { flex-shrink: 0; }`],
  template: `
    <ion-item button [detail]="false" (click)="selected.emit(doc())">
      <ion-icon slot="start" src="{{ 'document' | svgIcon }}" />
      <ion-label>
        <h2>{{ doc().title }}</h2>
        <p>{{ folderName() || i18n().folder_unknown() }}</p>
        <p class="ion-hide-sm-down">{{ lastImport() }}</p>
        @if (doc().lastError && state() === 'error') {
          <p class="error">{{ errorText() }}</p>
        }
      </ion-label>
      @if (doc().autoImport && state() !== 'gone') {
        <ion-chip slot="end" color="medium" class="ion-hide-sm-down">{{ i18n().auto_chip() }}</ion-chip>
      }
      <ion-chip slot="end" [color]="stateColor()">{{ stateLabel() }}</ion-chip>
    </ion-item>
  `,
})
export class ExternalDocItem {
  public readonly doc = input.required<ExternalDocModel>();
  public readonly state = input.required<ExternalDocState>();
  public readonly folderName = input('');
  /** the translated `doc().lastError` (an i18n key from the server), resolved by the parent */
  public readonly errorText = input('');
  public readonly i18n = input.required<ExternalDocI18n>();

  public readonly selected = output<ExternalDocModel>();

  protected readonly stateColor = computed(() => STATE_COLOR[this.state()]);

  protected readonly stateLabel = computed(() => {
    const i18n = this.i18n();
    switch (this.state()) {
      case 'ok': return i18n.state_ok();
      case 'pending': return i18n.state_pending();
      case 'error': return i18n.state_error();
      case 'gone': return i18n.state_gone();
      case 'reconnect': return i18n.state_reconnect();
    }
  });

  protected readonly lastImport = computed(() => {
    const at = prettyFormatDateTime(this.doc().lastImportAt);
    return at ? fill(this.i18n().last_import(), { date: at }) : this.i18n().never_imported();
  });
}
