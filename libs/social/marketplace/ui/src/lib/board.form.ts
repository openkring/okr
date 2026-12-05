import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonCol, IonGrid, IonLabel, IonNote, IonRow, IonSegment, IonSegmentButton } from '@ionic/angular';

import { Handover, ListingDirection, MarketplaceBoardModel, OfferKind, RoleName } from '@okr/shared-models';
import { Checkbox, CheckboxI18n, ErrorNote, NumberInput, NumberInputI18n, TextareaInput, TextareaInputI18n, TextInput, TextInputI18n } from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { coerceBoolean } from '@okr/shared-util-core';
import { boardValidations, MarketplaceI18n } from '@okr/social-marketplace-util';

const OFFER_KINDS: OfferKind[] = ['sell', 'lend', 'rent', 'giveAway'];
const HANDOVERS: Handover[] = ['pickup', 'selfDismantle', 'delivery', 'shipping'];
const POSTING_ROLES: RoleName[] = ['registered', 'privileged', 'admin'];
const DIRECTIONS: ListingDirection[] = ['offer', 'request'];

/** The phase A settings of a marketplace board (spec 1.183 §11.3). No save button: the parent's change-confirmation drives saving. */
@Component({
  selector: 'okr-board-form',
  standalone: true,
  imports: [
    ErrorNote, TextInput, TextareaInput, Checkbox, NumberInput,
    IonGrid, IonRow, IonCol, IonCard, IonCardContent, IonSegment, IonSegmentButton, IonLabel, IonNote,
  ],
  styles: [`
    @media (width <= 600px) { ion-card { margin: 5px; } }
    .group-label { display: block; padding: 8px 16px 0; }
  `],
  template: `
    @if (showForm()) {
      <form novalidate>
        <ion-card>
          <ion-card-content class="ion-no-padding">
            <ion-grid>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="nameI18n()" [value]="name()" (valueChange)="onFieldChange('name', $event)"
                    [autofocus]="true" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="nameErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="ownerI18n()" [value]="owner()" (valueChange)="onFieldChange('owner', $event)"
                    [showHelper]="true" [readOnly]="isReadOnly()" />
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12">
                  <okr-textarea-input [i18n]="descriptionI18n()" [value]="description()" (valueChange)="onFieldChange('description', $event)"
                    [readOnly]="isReadOnly()" />
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12">
                  <ion-note class="group-label">{{ i18n().board_directions }}</ion-note>
                  @for (direction of directions; track direction) {
                    <okr-checkbox [i18n]="directionI18n(direction)" [checked]="directionsOf().includes(direction)"
                      (checkedChange)="onToggle('directions', direction, $event)" [readOnly]="isReadOnly()" />
                  }
                  <okr-error-note [errors]="directionsErrors()" />
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12">
                  <ion-note class="group-label">{{ i18n().board_offer_kinds }}</ion-note>
                  @for (kind of offerKinds; track kind) {
                    <okr-checkbox [i18n]="offerKindI18n(kind)" [checked]="offerKindsOf().includes(kind)"
                      (checkedChange)="onToggle('offerKinds', kind, $event)" [readOnly]="isReadOnly()" />
                  }
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12">
                  <ion-note class="group-label">{{ i18n().board_handovers }}</ion-note>
                  @for (handover of handovers; track handover) {
                    <okr-checkbox [i18n]="handoverI18n(handover)" [checked]="handoversOf().includes(handover)"
                      (checkedChange)="onToggle('handovers', handover, $event)" [readOnly]="isReadOnly()" />
                  }
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="categoryListI18n()" [value]="categoryListKey()" (valueChange)="onFieldChange('categoryListKey', $event)"
                    [readOnly]="isReadOnly()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="propertyFieldsI18n()" [value]="propertyFields()" (valueChange)="onPropertyFieldsChange($event)"
                    [showHelper]="true" [readOnly]="isReadOnly()" />
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12">
                  <ion-note class="group-label">{{ i18n().board_posting_role }}</ion-note>
                  <ion-segment [value]="postingRole()" [disabled]="isReadOnly()" (ionChange)="onFieldChange('postingRole', $any($event.detail.value))">
                    @for (role of postingRoles; track role) {
                      <ion-segment-button [value]="role"><ion-label>{{ roleLabel(role) }}</ion-label></ion-segment-button>
                    }
                  </ion-segment>
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-checkbox [i18n]="allowEmailI18n()" [checked]="allowEmailContact()"
                    (checkedChange)="onFieldChange('allowEmailContact', $event)" [readOnly]="isReadOnly()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-checkbox [i18n]="requiresApprovalI18n()" [checked]="requiresApproval()"
                    (checkedChange)="onFieldChange('requiresApproval', $event)" [readOnly]="isReadOnly()" />
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-number-input [i18n]="maxDurationI18n()" [value]="maxDurationDays()" (valueChange)="onFieldChange('maxDurationDays', $event ?? 0)"
                    [integer]="true" [min]="0" [showHelper]="true" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="maxDurationErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-number-input [i18n]="maxImagesI18n()" [value]="maxImages()" (valueChange)="onFieldChange('maxImages', $event ?? 0)"
                    [integer]="true" [min]="0" [max]="20" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="maxImagesErrors()" />
                </ion-col>
              </ion-row>
            </ion-grid>
          </ion-card-content>
        </ion-card>
      </form>
    }
  `,
})
export class BoardForm {
  protected readonly offerKinds = OFFER_KINDS;
  protected readonly handovers = HANDOVERS;
  protected readonly postingRoles = POSTING_ROLES;
  protected readonly directions = DIRECTIONS;

  // inputs
  public formData = model.required<MarketplaceBoardModel>();
  public readonly i18n = input.required<MarketplaceI18n>();
  public readonly readOnly = input(false);
  public readonly showForm = input(true);

  // outputs
  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();

  protected readonly boardForm = form(this.formData, (path) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    validateVestTree(path, boardValidations as any),
  );
  private readonly validationResult = vestErrors(this.boardForm);
  protected readonly nameErrors = computed(() => this.validationResult().getErrors('name'));
  protected readonly maxDurationErrors = computed(() => this.validationResult().getErrors('maxDurationDays'));
  protected readonly maxImagesErrors = computed(() => this.validationResult().getErrors('maxImages'));
  protected readonly directionsErrors = computed(() => this.validationResult().getErrors('directions'));

  constructor() {
    effect(() => this.valid.emit(this.boardForm().valid()));
  }

  // field accessors
  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  protected readonly name = computed(() => this.formData()?.name ?? '');
  protected readonly description = computed(() => this.formData()?.description ?? '');
  protected readonly owner = computed(() => this.formData()?.owner ?? '');
  protected readonly directionsOf = computed(() => this.formData()?.directions ?? ['offer']);
  protected readonly offerKindsOf = computed(() => this.formData()?.offerKinds ?? []);
  protected readonly handoversOf = computed(() => this.formData()?.handovers ?? []);
  protected readonly categoryListKey = computed(() => this.formData()?.categoryListKey ?? '');
  protected readonly propertyFields = computed(() => (this.formData()?.propertyFields ?? []).join(', '));
  protected readonly postingRole = computed(() => this.formData()?.postingRole ?? 'registered');
  protected readonly allowEmailContact = computed(() => this.formData()?.allowEmailContact === true);
  protected readonly requiresApproval = computed(() => this.formData()?.requiresApproval === true);
  protected readonly maxDurationDays = computed(() => this.formData()?.maxDurationDays ?? 0);
  protected readonly maxImages = computed(() => this.formData()?.maxImages ?? 0);

  // per-field i18n for the shared/ui primitives
  protected readonly nameI18n = computed(() => ({ name: 'name', label: this.i18n().board_name, placeholder: '', helper: '' }) as TextInputI18n);
  protected readonly ownerI18n = computed(() => ({ name: 'owner', label: this.i18n().board_owner, placeholder: '', helper: this.i18n().board_owner_helper }) as TextInputI18n);
  protected readonly descriptionI18n = computed(() => ({ name: 'description', label: this.i18n().board_description, placeholder: '' }) as TextareaInputI18n);
  protected readonly categoryListI18n = computed(() => ({ name: 'categoryListKey', label: this.i18n().board_category_list, placeholder: '', helper: '' }) as TextInputI18n);
  protected readonly propertyFieldsI18n = computed(() => ({ name: 'propertyFields', label: this.i18n().board_property_fields, placeholder: '', helper: this.i18n().board_property_fields_helper }) as TextInputI18n);
  protected readonly allowEmailI18n = computed(() => ({ name: 'allowEmailContact', label: this.i18n().board_allow_email, helper: '' }) as CheckboxI18n);
  protected readonly requiresApprovalI18n = computed(() => ({ name: 'requiresApproval', label: this.i18n().board_requires_approval, helper: '' }) as CheckboxI18n);
  protected readonly maxDurationI18n = computed(() => ({ name: 'maxDurationDays', label: this.i18n().board_max_duration, placeholder: '', helper: this.i18n().board_max_duration_helper }) as NumberInputI18n);
  protected readonly maxImagesI18n = computed(() => ({ name: 'maxImages', label: this.i18n().board_max_images, placeholder: '', helper: '' }) as NumberInputI18n);

  protected directionI18n(direction: ListingDirection): CheckboxI18n {
    const label = direction === 'offer' ? this.i18n().board_direction_offer : this.i18n().board_direction_request;
    return { name: direction, label, helper: '' };
  }

  protected offerKindI18n(kind: OfferKind): CheckboxI18n {
    const labels: Record<OfferKind, string> = {
      sell: this.i18n().offer_kind_sell,
      lend: this.i18n().offer_kind_lend,
      rent: this.i18n().offer_kind_rent,
      giveAway: this.i18n().offer_kind_give_away,
    };
    return { name: kind, label: labels[kind], helper: '' };
  }

  protected handoverI18n(handover: Handover): CheckboxI18n {
    const labels: Record<Handover, string> = {
      pickup: this.i18n().handover_pickup,
      selfDismantle: this.i18n().handover_self_dismantle,
      delivery: this.i18n().handover_delivery,
      shipping: this.i18n().handover_shipping,
    };
    return { name: handover, label: labels[handover], helper: '' };
  }

  protected roleLabel(role: RoleName): string {
    const labels: Partial<Record<RoleName, string>> = {
      registered: this.i18n().role_registered,
      privileged: this.i18n().role_privileged,
      admin: this.i18n().role_admin,
    };
    return labels[role] ?? role;
  }

  protected onFieldChange(fieldName: string, fieldValue: unknown): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, [fieldName]: fieldValue }));
  }

  /** adds or removes one value of an array field, keeping the canonical order */
  protected onToggle(fieldName: 'offerKinds' | 'handovers' | 'directions', value: string, on: boolean): void {
    const all: string[] = fieldName === 'offerKinds' ? OFFER_KINDS : fieldName === 'handovers' ? HANDOVERS : DIRECTIONS;
    const current = (this.formData()?.[fieldName] ?? (fieldName === 'directions' ? ['offer'] : [])) as string[];
    const next = all.filter((v) => (v === value ? on : current.includes(v)));
    this.onFieldChange(fieldName, next);
  }

  protected onPropertyFieldsChange(text: string): void {
    this.onFieldChange('propertyFields', text.split(',').map((s) => s.trim()).filter((s) => s.length > 0));
  }
}
