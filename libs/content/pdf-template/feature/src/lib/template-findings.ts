// libs/content/pdf-template/feature/src/lib/template-findings.ts
import { Component, computed, input, output } from '@angular/core';
import { IonButton, IonIcon, IonItem, IonLabel } from '@ionic/angular';

import { FindingRow, groupFindings, TemplateFinding, TemplateI18n } from '@okr/content-pdf-template-util';
import { Field } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { fill } from '@okr/shared-util-core';

/** Lists what does not match between the text and the fields of a template. Shows nothing without findings. */
@Component({
  selector: 'okr-template-findings',
  standalone: true,
  imports: [SvgIconPipe, IonItem, IonIcon, IonLabel, IonButton],
  styles: [`
    /* the text below stays in view, however long the list is */
    :host { display: block; flex: 0 0 auto; max-height: 30dvh; overflow-y: auto; }
    .detail { font-family: monospace; font-size: 0.75rem; white-space: pre-wrap; word-break: break-word; }
  `],
  template: `
    @for (row of rows(); track $index) {
      <ion-item lines="none">
        <ion-icon slot="start" src="{{ (row.isBlocking ? 'alert-circle' : 'warning') | svgIcon }}" [color]="row.isBlocking ? 'danger' : 'warning'" />
        <ion-label class="ion-text-wrap">
          {{ row.text }}
          @if (row.detail) {
            <p class="detail">{{ row.detail }}</p>
          }
        </ion-label>
        @if (row.canCreate && !readOnly()) {
          <ion-button slot="end" fill="outline" (click)="createField.emit(row.name)">{{ i18n().finding_create_field() }}</ion-button>
        }
      </ion-item>
    }
  `,
})
export class TemplateFindings {
  // inputs
  public readonly findings = input.required<TemplateFinding[]>();
  public readonly fields = input.required<Field[]>();
  public readonly i18n = input.required<TemplateI18n>();
  public readonly readOnly = input(false);

  // outputs
  /** the key of the field to create */
  public readonly createField = output<string>();

  protected readonly rows = computed(() =>
    groupFindings(this.findings(), this.fields()).map((row) => ({ ...row, text: this.textOf(row) })));

  private textOf(row: FindingRow): string {
    const i18n = this.i18n();
    const text = fill({
      unknown:      i18n.finding_unknown,
      raw:          i18n.finding_raw,
      compile:      i18n.finding_compile,
      unused:       i18n.finding_unused,
      noSignatures: i18n.finding_no_signatures,
    }[row.kind](), { name: row.name });
    if (row.lines.length === 0) return text;
    const place = row.lines.length === 1 ? i18n.finding_line() : i18n.finding_lines();
    return `${text} (${fill(place, { n: row.lines.join(', ') })})`;
  }
}
