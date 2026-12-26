import { Component, computed, effect, inject, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonCol, IonGrid, IonRow } from '@ionic/angular';

import { DEFAULT_NOTES, DEFAULT_TAGS, DESCRIPTION_LENGTH, NAME_LENGTH, SHORT_NAME_LENGTH, URL_LENGTH } from '@okr/shared-constants';
import { MANUAL_SOURCES, PARTNER_SEGMENTS, PROSPECT_SOURCE, PROSPECT_STAGES, ProspectMilestone, ProspectModel, ProspectStage, RoleName, UserModel } from '@okr/shared-models';
import {
  Chips, DateInput, DateInputI18n, ErrorNote, StringSelect, StringSelectI18n, TextareaInput, TextareaInputI18n,
  TextInput, TextInputI18n,
} from '@okr/shared-ui';
import { MODEL_SELECTOR, validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { coerceBoolean, hasRole } from '@okr/shared-util-core';

import { ProspectMilestonesForm } from './prospect-milestones.form';
import { isSourceEditable, ProspectI18n, SourceOption, StageOption, prospectStage, prospectValidations } from '@okr/business-prospect-util';

/**
 * The editable half of a prospect (spec 1.192 §5).
 *
 * Not here on purpose: contact details (addresses, edited on the prospect page), `status` and the
 * claim fields (written by the claim callables), and `enrichedAt`/`summary`/`summaryAt` (written by
 * the agent). `customer` is selectable: «Kunde» can be set by hand, and a converted lead shows it too.
 */
@Component({
  selector: 'okr-prospect-form',
  standalone: true,
  imports: [
    ErrorNote, TextInput, TextareaInput, DateInput, StringSelect, Chips, ProspectMilestonesForm,
    IonGrid, IonRow, IonCol, IonCard, IonCardContent,
  ],
  styles: [`@media (width <= 600px) { ion-card { margin: 5px;} } .pick { cursor: pointer; }`],
  template: `
    @if (showForm()) {
      <form novalidate>

        <ion-card>
          <ion-card-content class="ion-no-padding">
            <ion-grid>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="nameI18n()" [value]="name()" (valueChange)="onFieldChange('name', $event)"
                    [autofocus]="true" [maxLength]="nameLength" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="nameErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-string-select [i18n]="segmentI18n()" [stringList]="segmentValues" [labels]="segmentLabels()"
                    [selectedString]="segment()" (selectedStringChange)="onFieldChange('segment', $event)"
                    [readOnly]="isReadOnly()" />
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <!-- a picked person sets personKey + contactName; a typed name only contactName -->
                  <div class="pick" (click)="selectPerson()" (keydown.enter)="selectPerson(); $event.preventDefault()" (keydown.space)="selectPerson(); $event.preventDefault()">
                    <okr-text-input [i18n]="contactNameI18n()" [value]="contactName()" [maxLength]="nameLength" [readOnly]="true" />
                  </div>
                  <okr-error-note [errors]="contactNameErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  @if (sourceEditable()) {
                    <okr-string-select [i18n]="sourceI18n()" [stringList]="sourceValues()" [labels]="sourceLabels()"
                      [selectedString]="source()" (selectedStringChange)="onFieldChange('source', $event)"
                      [readOnly]="isReadOnly()" />
                  } @else {
                    <!-- written by a function (e.g. the self-signup): shown, never changed -->
                    <okr-text-input [i18n]="sourceTextI18n()" [value]="sourceText()" [readOnly]="true" />
                  }
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-string-select [i18n]="stageI18n()" [stringList]="stageValues()" [labels]="stageLabels()"
                    [selectedString]="stage()" (selectedStringChange)="onFieldChange('stage', $event)"
                    [readOnly]="isReadOnly()" />
                </ion-col>
                @if (stage() === 'lost') {
                  <ion-col size="12" size-md="6">
                    <okr-text-input [i18n]="lostReasonI18n()" [value]="lostReason()"
                      (valueChange)="onFieldChange('lostReason', $event)" [maxLength]="descriptionLength" [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="lostReasonErrors()" />
                  </ion-col>
                }
              </ion-row>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="nextStepI18n()" [value]="nextStep()"
                    (valueChange)="onFieldChange('nextStep', $event)" [maxLength]="descriptionLength" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="nextStepErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-date-input [i18n]="nextStepDateI18n()" [storeDate]="nextStepDate()"
                    (storeDateChange)="onFieldChange('nextStepDate', $event)" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="nextStepDateErrors()" />
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="websiteI18n()" [value]="website()" (valueChange)="onFieldChange('website', $event)"
                    [maxLength]="urlLength" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="websiteErrors()" />
                </ion-col>
                <ion-col size="12" size-md="3">
                  <!-- a picked location sets locationKey + city; a typed place only city -->
                  <div class="pick" (click)="selectLocation()" (keydown.enter)="selectLocation(); $event.preventDefault()" (keydown.space)="selectLocation(); $event.preventDefault()">
                    <okr-text-input [i18n]="cityI18n()" [value]="city()" [maxLength]="shortNameLength" [readOnly]="true" />
                  </div>
                  <okr-error-note [errors]="cityErrors()" />
                </ion-col>
                <ion-col size="12" size-md="3">
                  <okr-text-input [i18n]="orgSizeI18n()" [value]="orgSize()" (valueChange)="onFieldChange('orgSize', $event)"
                    [maxLength]="shortNameLength" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="orgSizeErrors()" />
                </ion-col>
              </ion-row>
            </ion-grid>
          </ion-card-content>
        </ion-card>

        <okr-prospect-milestones-form [i18n]="i18n()" [milestones]="milestones()" [isPlatform]="isPlatform()"
          [tenantIds]="tenantIds()" [readOnly]="isReadOnly()" [errorsOf]="milestoneErrors"
          (milestonesChange)="onMilestonesChange($event)" />

        <!-- guarded, always last -->
        @if (hasRole('admin')) {
          <okr-chips chipName="tag" [storedChips]="tags()" (storedChipsChange)="onFieldChange('tags', $event)"
            [allChips]="allTags()" [readOnly]="isReadOnly()" />
        }
        @if (hasRole('admin')) {
          <okr-textarea-input variant="card" [i18n]="notesI18n()" [value]="notes()"
            (valueChange)="onFieldChange('notes', $event)" [maxLength]="descriptionLength" [readOnly]="isReadOnly()" />
        }
      </form>
    }
  `,
})
export class ProspectForm {
  /** kept in step with the caps the Vest suite enforces on these fields */
  protected readonly nameLength = NAME_LENGTH;
  protected readonly shortNameLength = SHORT_NAME_LENGTH;
  protected readonly descriptionLength = DESCRIPTION_LENGTH;
  protected readonly urlLength = URL_LENGTH;

  private readonly modelSelectService = inject(MODEL_SELECTOR);

  protected readonly segmentValues: string[] = [...PARTNER_SEGMENTS];

  // inputs
  public readonly i18n = input.required<ProspectI18n>();
  /** the tenant's stage and source lists (categories); without them the code defaults apply */
  public readonly stageOptions = input<StageOption[] | undefined>(undefined);
  public readonly sourceOptions = input<SourceOption[] | undefined>(undefined);
  public formData = model.required<ProspectModel>();
  public readonly currentUser = input<UserModel | undefined>();
  public readonly allTags = input(DEFAULT_TAGS);
  public readonly tenantId = input.required<string>();
  public readonly readOnly = input(true);
  public readonly showForm = input(true);
  /** true in the platform tenant, where the platform-only parts of the CRM show */
  public readonly isPlatform = input(false);
  /** the tenant ids that have an app-config (milestone tenant select, platform only) */
  public readonly tenantIds = input<string[]>([]);

  // outputs
  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();

  // The suite needs tenantId and allTags, which validateVestTree does not pass — the bridge
  // calls it through a closure that adds them.
  private readonly suiteWithContext = (model: ProspectModel) =>
    prospectValidations(model, this.tenantId(), this.allTags());
  protected readonly prospectForm = form(this.formData, (path) =>
    validateVestTree(path, this.suiteWithContext as any),
  );

  private readonly validationResult = vestErrors(this.prospectForm);
  protected nameErrors = computed(() => this.validationResult().getErrors('name'));
  protected contactNameErrors = computed(() => this.validationResult().getErrors('contactName'));
  protected lostReasonErrors = computed(() => this.validationResult().getErrors('lostReason'));
  protected nextStepErrors = computed(() => this.validationResult().getErrors('nextStep'));
  protected nextStepDateErrors = computed(() => this.validationResult().getErrors('nextStepDate'));
  protected websiteErrors = computed(() => this.validationResult().getErrors('website'));
  protected cityErrors = computed(() => this.validationResult().getErrors('city'));
  protected orgSizeErrors = computed(() => this.validationResult().getErrors('orgSize'));

  /** the errors of one milestone key (`milestone.<kind>.<field>`), read off the same Vest run */
  protected readonly milestoneErrors = (key: string): string[] => this.validationResult().getErrors(key);

  constructor() {
    effect(() => this.valid.emit(this.prospectForm().valid()));
  }

  // computed field accessors
  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  protected readonly name = computed(() => this.formData()?.name ?? '');
  protected readonly segment = computed(() => this.formData()?.segment ?? 'club');
  protected readonly contactName = computed(() => this.formData()?.contactName ?? '');
  protected readonly source = computed(() => this.formData()?.source ?? '');
  /** effective stage: a converted lead (also a legacy doc without `stage: 'customer'`) shows «Kunde» */
  protected readonly stage = computed<ProspectStage>(() => {
    const p = this.formData();
    return p ? prospectStage(p) : 'new';
  });
  protected readonly lostReason = computed(() => this.formData()?.lostReason ?? '');
  protected readonly nextStep = computed(() => this.formData()?.nextStep ?? '');
  protected readonly nextStepDate = computed(() => this.formData()?.nextStepDate ?? '');
  protected readonly website = computed(() => this.formData()?.website ?? '');
  protected readonly city = computed(() => this.formData()?.city ?? '');
  protected readonly orgSize = computed(() => this.formData()?.orgSize ?? '');
  protected readonly notes = computed(() => this.formData()?.notes ?? DEFAULT_NOTES);
  protected readonly milestones = computed<ProspectMilestone[]>(() => this.formData()?.milestones ?? []);
  protected readonly tags = computed(() => this.formData()?.tags ?? DEFAULT_TAGS);

  /** A new prospect or one entered by hand may change its source; a function-written one is shown only. */
  protected readonly sourceEditable = computed(() => isSourceEditable(this.source()));

  protected readonly segmentLabels = computed(() => this.segmentValues.map((s) => this.segmentLabel(s)));
  /** visible stages in the tenant's order; the lead's current stage stays selectable even when hidden */
  private readonly stageChoices = computed(() => {
    const list: { key: string; label: string; hidden?: boolean }[] =
      this.stageOptions() ?? PROSPECT_STAGES.map((key) => ({ key, label: this.stageLabel(key) }));
    const current = this.stage();
    return list.filter((o) => !o.hidden || o.key === current);
  });
  protected readonly stageValues = computed<string[]>(() => this.stageChoices().map((o) => o.key));
  protected readonly stageLabels = computed(() => this.stageChoices().map((o) => o.label));
  /** the tenant's sources; a stored source the list no longer names stays selectable */
  private readonly sourceChoices = computed(() => {
    const list = this.sourceOptions() ?? MANUAL_SOURCES.map((key) => ({ key, label: this.sourceLabel(key) }));
    const current = this.source();
    return current && !list.some((o) => o.key === current) ? [...list, { key: current, label: this.sourceLabel(current) }] : list;
  });
  protected readonly sourceValues = computed<string[]>(() => this.sourceChoices().map((o) => o.key));
  protected readonly sourceLabels = computed(() => this.sourceChoices().map((o) => o.label));
  protected readonly sourceText = computed(() => this.sourceLabel(this.source()));

  protected segmentLabel(value: string): string {
    const i = this.i18n();
    const map: Record<string, () => string> = {
      club: i.segment_club, alumni: i.segment_alumni, steg: i.segment_steg, coop: i.segment_coop, kmu: i.segment_kmu,
      foundation: i.segment_foundation,
    };
    return map[value]?.() ?? value;
  }

  protected stageLabel(value: string): string {
    const i = this.i18n();
    const map: Record<string, () => string> = {
      new: i.stage_new, contacted: i.stage_contacted, demo: i.stage_demo, trial: i.stage_trial,
      customer: i.stage_customer, lost: i.stage_lost,
    };
    return map[value]?.() ?? value;
  }

  protected sourceLabel(value: string): string {
    const i = this.i18n();
    const map: Record<string, () => string> = {
      [PROSPECT_SOURCE.manual]: i.source_manual, [PROSPECT_SOURCE.cold]: i.source_cold,
      [PROSPECT_SOURCE.selfSignup]: i.source_self_signup,
      [PROSPECT_SOURCE.website]: i.source_website, [PROSPECT_SOURCE.reference]: i.source_reference,
      [PROSPECT_SOURCE.direct]: i.source_direct,
    };
    return map[value]?.() ?? value;   // an unknown origin (e.g. `kring.ch`) is shown as stored
  }

  private text(name: string, label: string, helper = ''): TextInputI18n {
    return { name, label, placeholder: '', helper };
  }

  protected nameI18n = computed(() => this.text('name', this.i18n().form_name()));
  protected contactNameI18n = computed(() => this.text('contactName', this.i18n().form_contact_name()));
  protected lostReasonI18n = computed(() => this.text('lostReason', this.i18n().form_lost_reason(), this.i18n().form_lost_reason_helper()));
  protected nextStepI18n = computed(() => this.text('nextStep', this.i18n().form_next_step()));
  protected websiteI18n = computed(() => this.text('website', this.i18n().form_website(), this.i18n().form_website_helper()));
  protected cityI18n = computed(() => this.text('city', this.i18n().form_location()));
  protected orgSizeI18n = computed(() => this.text('orgSize', this.i18n().form_org_size()));

  protected segmentI18n = computed(() => ({ name: 'segment', label: this.i18n().form_segment() } as StringSelectI18n));
  protected sourceI18n = computed(() => ({ name: 'source', label: this.i18n().form_source() } as StringSelectI18n));
  protected stageI18n = computed(() => ({ name: 'stage', label: this.i18n().form_stage() } as StringSelectI18n));
  /** the read-only text-input variant of source needs a TextInputI18n */
  protected sourceTextI18n = computed(() => this.text('source', this.i18n().form_source()));

  protected nextStepDateI18n = computed(() => ({
    name: 'nextStepDate',
    label: this.i18n().form_next_step_date(),
    placeholder: '',
  } as DateInputI18n));

  protected notesI18n = computed(() => ({
    name: 'notes',
    label: this.i18n().form_notes(),
    placeholder: '',
  } as TextareaInputI18n));

  /** Person picker: a predefined person fills personKey + contactName, a custom one only the name. */
  protected async selectPerson(): Promise<void> {
    if (this.isReadOnly()) return;
    const avatar = await this.modelSelectService.selectPersonAvatar('', this.i18n().form_contact_name(), true);
    if (!avatar) return;
    const predefined = avatar.modelType === 'person' && !!avatar.key;
    this.dirty.emit(true);
    this.formData.update((vm) => ({
      ...vm,
      personKey: predefined ? avatar.key : '',
      contactName: predefined ? `${avatar.name1} ${avatar.name2}`.trim() : (avatar.label || `${avatar.name1} ${avatar.name2}`.trim()),
    }));
  }

  /** Location picker: a predefined location fills locationKey + city, a custom one only the city. */
  protected async selectLocation(): Promise<void> {
    if (this.isReadOnly()) return;
    const result = await this.modelSelectService.selectLocation('', true, true);
    if (result?.kind === 'predefined') {
      this.dirty.emit(true);
      this.formData.update((vm) => ({ ...vm, locationKey: result.location.okey, city: result.location.name }));
    } else if (result?.kind === 'custom') {
      this.dirty.emit(true);
      this.formData.update((vm) => ({ ...vm, locationKey: '', city: result.label }));
    }
  }

  protected onMilestonesChange(milestones: ProspectMilestone[]): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, milestones }));
  }

  protected onFieldChange(fieldName: string, fieldValue: string | string[]): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, [fieldName]: fieldValue }));
  }

  protected hasRole(role: RoleName): boolean {
    return hasRole(role, this.currentUser());
  }
}
