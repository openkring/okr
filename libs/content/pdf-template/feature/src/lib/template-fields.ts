// libs/content/pdf-template/feature/src/lib/template-fields.ts
import { CdkDrag, CdkDragDrop, CdkDragHandle, CdkDropList, CdkDropListGroup, moveItemInArray } from '@angular/cdk/drag-drop';
import { CdkScrollable } from '@angular/cdk/scrolling';
import { Component, computed, inject, input, output } from '@angular/core';
import { AlertController, IonButton, IonChip, IonIcon, IonItem, IonLabel, ModalController } from '@ionic/angular';

import { newTemplateField, RESERVED_FIELD_KEYS, TEMPLATE_FIELD_TYPES, withFieldOrder } from '@okr/content-pdf-template-util';
import { FieldConfigModal, FieldTypeDef, FieldTypeLibrary } from '@okr/forms-ui';
import {
  conditionalBlockMembers, conditionOpLabels, describeRule, fieldsReferencing, findRuleIssues, FORM_I18N_KEYS, FormI18n,
  isInputField, removeReferencesTo, ruleConnectors,
} from '@okr/forms-util';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { Field } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { confirm } from '@okr/shared-util-angular';
import { fill } from '@okr/shared-util-core';

/** The form fields of a template: the library on the left, the fields in their order on the right. */
@Component({
  selector: 'okr-template-fields',
  standalone: true,
  imports: [
    SvgIconPipe, FieldTypeLibrary,
    CdkDropList, CdkDropListGroup, CdkDrag, CdkDragHandle, CdkScrollable,
    IonItem, IonLabel, IonIcon, IonButton, IonChip,
  ],
  styles: [`
    :host { display: block; flex: 1 1 auto; min-height: 0; }
    /* the element that scrolls is marked cdkScrollable: ion-content scrolls inside its shadow DOM, where the CDK
       cannot see it, and a drag would not scroll along */
    .scroll  { height: 100%; overflow-y: auto; }
    .layout  { display: flex; min-height: 100%; }
    .library { width: 260px; border-right: 1px solid var(--ion-border-color); position: sticky; top: 0; align-self: flex-start; }
    .canvas  { flex: 1; min-width: 0; min-height: 200px; margin: 8px; padding: 8px; border: 2px dashed var(--ion-color-light-shade); border-radius: 8px; }
    .empty   { display: flex; align-items: center; justify-content: center; height: 120px; color: var(--ion-color-medium); }
    .field-row { display: flex; align-items: center; background: var(--ion-item-background); border-radius: 6px; margin: 4px 0; }
    .field-row ion-item { flex: 1; min-width: 0; }
    .field-row.in-block { margin-left: 24px; border-left: 3px solid var(--ion-color-light-shade); }
    [cdkDragHandle] { cursor: grab; }
    .cdk-drag-preview     { opacity: 0.8; box-shadow: 0 4px 16px rgba(0,0,0,0.2); }
    .cdk-drag-placeholder { opacity: 0.3; }
    .cdk-drop-list-dragging .field-row:not(.cdk-drag-placeholder) { transition: transform 250ms cubic-bezier(0,0,0.2,1); }
    @media (width <= 600px) {
      .layout  { flex-direction: column; }
      .library { width: 100%; height: 220px; position: static; border-right: none; }
    }
  `],
  template: `
    <div class="scroll" cdkScrollable>
      <div class="layout" cdkDropListGroup>
        @if (!readOnly()) {
          <div class="library">
            <okr-field-type-library [i18n]="i18n" [allowedTypes]="fieldTypes" (fieldAdded)="addField($event, fields().length)" />
          </div>
        }
        <div class="canvas" cdkDropList [cdkDropListData]="fields()" [cdkDropListDisabled]="readOnly()" (cdkDropListDropped)="onDrop($event)">
          @for (row of rows(); track row.field.id) {
            <div class="field-row" [class.in-block]="row.isInBlock" cdkDrag [cdkDragData]="row.field">
              <ion-item lines="none">
                @if (!readOnly()) {
                  <ion-icon slot="start" src="{{ 'reorder-four' | svgIcon }}" cdkDragHandle />
                }
                <ion-label class="ion-text-wrap">
                  <strong>{{ row.field.label }}</strong>
                  @if (row.isInput) {
                    <p>{{ row.field.key }}</p>
                  }
                  @if (row.rule) {
                    <p>{{ row.rule }}</p>
                  }
                  @for (issue of row.issues; track issue) {
                    <ion-chip color="warning">
                      <ion-icon src="{{ 'warning' | svgIcon }}" />
                      <ion-label>{{ issue }}</ion-label>
                    </ion-chip>
                  }
                </ion-label>
                @if (row.field.required) {
                  <ion-icon slot="end" color="danger" src="{{ 'alert-circle' | svgIcon }}" [attr.aria-label]="i18n.required()" />
                }
              </ion-item>
              @if (!readOnly()) {
                <ion-button fill="clear" (click)="editField(row.field)" [attr.aria-label]="i18n.field_title()">
                  <ion-icon slot="icon-only" src="{{ 'settings' | svgIcon }}" />
                </ion-button>
                <ion-button fill="clear" color="danger" (click)="removeField(row.field)" [attr.aria-label]="i18n.field_remove()">
                  <ion-icon slot="icon-only" src="{{ 'trash' | svgIcon }}" />
                </ion-button>
              }
            </div>
          } @empty {
            <div class="empty">{{ i18n.canvas_empty() }}</div>
          }
        </div>
      </div>
    </div>
  `,
})
export class TemplateFields {
  private readonly appStore = inject(AppStore);
  private readonly modalController = inject(ModalController);
  private readonly alertController = inject(AlertController);

  // inputs
  public readonly fields = input.required<Field[]>();
  public readonly readOnly = input(false);

  // outputs
  public readonly fieldsChange = output<Field[]>();
  /** after `fieldsChange`, when a field got another key: its placeholders in the text still have the old name */
  public readonly keyRenamed = output<{ from: string; to: string }>();

  protected readonly i18n = inject(I18nService).translateAll(FORM_I18N_KEYS) as FormI18n;
  protected readonly fieldTypes = TEMPLATE_FIELD_TYPES;

  protected readonly rows = computed(() => {
    const fields = this.fields();
    const blockMembers = conditionalBlockMembers(fields);
    const issues = findRuleIssues(fields);
    const opLabels = conditionOpLabels(this.i18n);
    const connectors = ruleConnectors(this.i18n);
    return fields.map((field) => ({
      field,
      isInput: isInputField(field),
      isInBlock: blockMembers.has(field.id),
      rule: field.visibleIf ? describeRule(field.visibleIf, fields, opLabels, connectors) : '',
      issues: issues.filter((issue) => issue.fieldId === field.id)
        .map((issue) => issue.reason === 'later' ? this.i18n.rule_issue_later() : this.i18n.rule_issue_missing()),
    }));
  });

  protected onDrop(event: CdkDragDrop<Field[]>): void {
    if (event.previousContainer !== event.container) {
      void this.addField(event.item.data as FieldTypeDef, event.currentIndex);
      return;
    }
    const fields = [...this.fields()];
    moveItemInArray(fields, event.previousIndex, event.currentIndex);
    this.fieldsChange.emit(withFieldOrder(fields));
  }

  /** Adds a field and opens its settings. A category needs a list, so without the settings it is not added. */
  protected async addField(def: FieldTypeDef, index: number): Promise<void> {
    const field = newTemplateField(def.type, this.fields(), { label: def.label });
    const edited = def.type === 'divider' ? undefined : await this.openSettings(field, this.insert(field, index));
    if (!edited && def.type === 'category') return;
    this.fieldsChange.emit(this.insert(edited ?? field, index));
  }

  protected async editField(field: Field): Promise<void> {
    const edited = await this.openSettings(field, this.fields());
    if (!edited) return;
    this.fieldsChange.emit(this.fields().map((f) => f.id === field.id ? edited : f));
    if (isInputField(edited) && edited.key !== field.key) this.keyRenamed.emit({ from: field.key, to: edited.key });
  }

  /** Conditions that use the field are removed with it, after a question. */
  protected async removeField(field: Field): Promise<void> {
    const dependents = fieldsReferencing(this.fields(), field.id);
    if (dependents.length > 0) {
      const names = dependents.map((f) => f.label || f.key).join(', ');
      const isConfirmed = await confirm(this.alertController, fill(this.i18n.field_remove_confirm(), { fields: names }),
        this.i18n.field_remove(), this.i18n.cancel(), true);
      if (!isConfirmed) return;
    }
    this.fieldsChange.emit(withFieldOrder(removeReferencesTo(this.fields().filter((f) => f.id !== field.id), field.id)));
  }

  private insert(field: Field, index: number): Field[] {
    const fields = [...this.fields()];
    fields.splice(index, 0, field);
    return withFieldOrder(fields);
  }

  /** The edited field, or undefined when the settings were closed without a change. */
  private async openSettings(field: Field, fields: Field[]): Promise<Field | undefined> {
    const categories = this.appStore.allCategories();
    const modal = await this.modalController.create({
      component: FieldConfigModal,
      componentProps: {
        // the copy in the list has the right place, which decides on the conditions offered
        field: fields.find((f) => f.id === field.id) ?? field,
        i18n: this.i18n,
        categoryNames: categories.map((c) => c.name),
        categories,
        fields,
        reservedKeys: [...RESERVED_FIELD_KEYS, ...fields.filter((f) => f.id !== field.id).map((f) => f.key)],
        simple: true,
      },
    });
    await modal.present();
    const { data, role } = await modal.onDidDismiss<Field>();
    return role === 'confirm' ? data : undefined;
  }
}
