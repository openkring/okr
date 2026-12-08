import { Component, input, output } from '@angular/core';
import { IonCard, IonCardContent, IonIcon, IonLabel } from '@ionic/angular';
import { SvgIconPipe } from '@okr/shared-pipes';
import { FieldType } from '@okr/shared-models';
import type { FormI18n } from '@okr/forms-util';

export interface FieldTypeDef {
  type: FieldType;
  label: string;
  icon: string;
  description: string;
  /** an «Eigene Angaben» template: the new field starts with `asProperty` on */
  asProperty?: boolean;
  /** translated name and description; the library resolves them into `label`/`description` */
  labelKey?: keyof FormI18n;
  descriptionKey?: keyof FormI18n;
}

/**
 * The palette (spec 1.204). `dropdown` and `radio` are not offered for new fields any more: a choice question is a
 * `category` field (a list under Kategorien shown as select, radio or checkboxes). Existing dropdown and radio fields
 * still open in the settings and save.
 */
export const FIELD_TYPE_DEFS: FieldTypeDef[] = [
  { type: 'text',      label: 'Textfeld',  icon: 'text',         description: 'Single- or multi-line text input' },
  { type: 'email',     label: 'Email',     icon: 'mail',         description: 'Email address with RFC 5322 validation' },
  { type: 'number',    label: 'Number',    icon: 'calendar-number',   description: 'Numeric input with min/max/step' },
  { type: 'phone',     label: 'Phone',     icon: 'tel',         description: 'International phone number (E.164)' },
  { type: 'iban',      label: 'IBAN',      icon: 'account',         description: 'Bank account number (ISO 13616)' },
  { type: 'ssn',       label: 'AHV-Nummer', icon: 'id-card',     description: 'Swiss social security number (AHV)',
    labelKey: 'fieldtype_ssn', descriptionKey: 'fieldtype_ssn_desc' },
  { type: 'password',  label: 'Password',  icon: 'lock-closed',  description: 'Masked input — stored as hash only' },
  { type: 'checkbox',  label: 'Checkbox',  icon: 'checkbox',     description: 'Boolean or multi-select checkboxes' },
  { type: 'file',      label: 'File',      icon: 'upload',       description: 'File upload (stored in bucket)' },
  { type: 'images',    label: 'Images',    icon: 'image',        description: 'Image upload (imgix URLs)' },
  { type: 'date',      label: 'Date',      icon: 'calendar',     description: 'Date picker (YYYYMMDD)' },
  { type: 'time',      label: 'Time',      icon: 'time',         description: 'Time-of-day picker (HH:mm)' },
  { type: 'signature', label: 'Signature', icon: 'shield',       description: 'Client-side signature capture' },
  { type: 'rating',    label: 'Rating',    icon: 'star',         description: 'Star rating (1–5 by default)' },
  { type: 'person',    label: 'Person',    icon: 'person',       description: 'Pick a person by name, or type one',
    labelKey: 'fieldtype_person', descriptionKey: 'fieldtype_person_desc' },
  { type: 'org',       label: 'Organisation', icon: 'people',    description: 'Pick an organisation (e.g. a club), or type one',
    labelKey: 'fieldtype_org', descriptionKey: 'fieldtype_org_desc' },
  { type: 'resource',  label: 'Ressource', icon: 'boat',         description: 'Pick a resource (e.g. a boat), or type one',
    labelKey: 'fieldtype_resource', descriptionKey: 'fieldtype_resource_desc' },
  { type: 'category',  label: 'Auswahl',   icon: 'list',         description: 'Choice from a category list: select, radio or checkboxes',
    labelKey: 'fieldtype_category', descriptionKey: 'fieldtype_category_desc' },
  { type: 'country',   label: 'Land',      icon: 'globe',        description: 'A country, stored as its ISO code',
    labelKey: 'fieldtype_country', descriptionKey: 'fieldtype_country_desc' },
  { type: 'implicit',  label: 'Unsichtbares Feld', icon: 'eye-off', description: 'Never shown — the value comes from the page or the link',
    labelKey: 'fieldtype_implicit', descriptionKey: 'fieldtype_implicit_desc' },
  { type: 'course',    label: 'Kurswahl',  icon: 'school',       description: 'The person picks an announced course',
    labelKey: 'fieldtype_course', descriptionKey: 'fieldtype_course_desc' },
  { type: 'label',     label: 'Label',     icon: 'info-circle', description: 'Static text — no input, not submitted' },
  { type: 'paragraph', label: 'Text',      icon: 'document',     description: 'Paragraph of text, optionally indented and small — not submitted' },
  { type: 'divider',   label: 'Divider',   icon: 'remove',       description: 'Visual separator line' },
];

@Component({
  selector: 'okr-field-type-card',
  standalone: true,
  imports: [SvgIconPipe, IonCard, IonCardContent, IonIcon, IonLabel],
  styles: [`
    ion-card { margin: 4px; cursor: grab; }
    ion-card-content { display: flex; align-items: center; gap: 8px; padding: 8px; }
    ion-icon { font-size: 20px; flex-shrink: 0; }
    .desc { font-size: 11px; color: var(--ion-color-medium); }
  `],
  template: `
    <ion-card (click)="add.emit(def())">
      <ion-card-content>
        <ion-icon src="{{ def().icon | svgIcon }}" />
        <div>
          <ion-label>{{ def().label }}</ion-label>
          <div class="desc">{{ def().description }}</div>
        </div>
      </ion-card-content>
    </ion-card>
  `,
})
export class FieldTypeCard {
  public readonly def = input.required<FieldTypeDef>();
  public readonly add = output<FieldTypeDef>();
}
