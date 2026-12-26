import { Component, computed, effect, input, OnInit, output, signal, untracked } from '@angular/core';
import { applyEach, disabled, FieldTree, form, validate, ValidationError } from '@angular/forms/signals';
import { IonButton } from '@ionic/angular';
import { BaseType, CategoryListModel, DerivedValue, Field, FormDefinitionModel, isKnownFieldType } from '@okr/shared-models';
import { FORM_OTHER_TEXT_MAX, ModelSelectChoice, PublicCourseOption, choiceByName, computeDerivedValues, coursesForAudience, getTodayStr, isModelSelect, resolveCoursePreselect, modelSelectKeyOf, shouldClearCourseChoice, getVisibleFieldIds, pickCategoryList, resolveFixedValues, resolveImplicitValues } from '@okr/shared-util-core';
import {
  allowsOther, defaultFor, FieldErrors, fieldErrors, FieldValidator, initialAnswers, inputKeysOf, isInputField, isOtherValue, otherKeyOf, startValues, validatorsFor,
} from '@okr/forms-util';
import { DEFAULT_FIELD_COURSE_I18N, DEFAULT_FIELD_OTHER_I18N, DEFAULT_FIELD_PICK_I18N, FieldCourseI18n, FieldOtherI18n, FieldPickI18n, FieldRenderer } from './field-renderer';

/** Required, and blank (spaces only) counts as empty — the server drops a blank «Andere» text. */
function requiredText(value: unknown): FieldErrors | null {
  return typeof value === 'string' && value.trim() !== '' ? null : { required: true };
}

/** an «Andere» text: at most the length the server takes */
function otherTextMax(value: unknown): FieldErrors | null {
  return typeof value === 'string' && value.length > FORM_OTHER_TEXT_MAX
    ? { maxlength: { requiredLength: FORM_OTHER_TEXT_MAX, actualLength: value.length } } : null;
}

/** an answer's error keys as Signal Forms errors (`kind` = the key the error note maps to a text) */
function toValidationErrors(errors: FieldErrors | null): ValidationError[] {
  return errors ? Object.keys(errors).map(kind => ({ kind })) : [];
}

/** sets an answer back to a value; true when that changed it */
function resetAnswer(answers: Answers, key: string, value: unknown): boolean {
  if (answers[key] === value) return false;
  answers[key] = value;
  return true;
}

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every(key => b.has(key));
}

/** the answers by key: every field's value (hidden ones included), the «Andere» texts, picker keys, honeypot and token */
type Answers = Record<string, unknown>;

@Component({
  selector: 'okr-form-renderer',
  standalone: true,
  imports: [IonButton, FieldRenderer],
  styles: [`
    .hp-field { position: absolute; left: -9999px; aria-hidden: true; }
    /* consecutive half/third fields share a line; a field that does not fit wraps to the next */
    .fields { display: flex; flex-wrap: wrap; align-items: flex-start; }
    .fields > okr-field-renderer { flex: 0 0 100%; min-width: 0; }
    .fields > okr-field-renderer.width-half  { flex-basis: 50%; }
    .fields > okr-field-renderer.width-third { flex-basis: 33.333%; }
    @media (width <= 576px) {
      .fields > okr-field-renderer.width-half,
      .fields > okr-field-renderer.width-third { flex-basis: 100%; }
    }
  `],
  template: `
    <form novalidate (submit)="onSubmit($event)">

      <!-- §10.1 HTML honeypot — must stay invisible to real users -->
      <div class="hp-field" aria-hidden="true">
        <label [for]="honeypotKey()">Leave this field empty</label>
        <input
          type="text"
          [name]="honeypotKey()"
          [id]="honeypotKey()"
          [value]="honeypotValue()"
          (input)="setAnswer(honeypotKey(), $any($event.target).value)"
          tabindex="-1"
          autocomplete="off"
        />
      </div>

      <!-- §10.3 JS token — populated by parent after fetch -->
      <input type="hidden" name="_jsToken" [value]="jsTokenValue()" />

      <div class="fields">
        @for (field of sortedFields(); track field.id) {
          <!-- an implicit field, and one the page fixed, only hold an answer: never mounted, so no label, help text or error note -->
          @if (field.type !== 'implicit' && !isFixed(field) && visibleIds().has(field.id)) {
            <okr-field-renderer [class]="'width-' + field.width" [field]="field" [answer]="answerOf(field.key)!"
              [category]="categoryOf(field)" [readOnly]="isLocked(field)" [otherAnswer]="otherAnswerOf(field)"
              [otherI18n]="otherI18n()"
              [choices]="choicesOf(field)" [keyAnswer]="keyAnswerOf(field)" [pickI18n]="pickI18n()"
              [courses]="courseList()" [audienceKnown]="courseAudienceValue() !== undefined" [courseI18n]="courseI18n()" />
          }
        }
      </div>
      @if (showSubmit()) {
        <ion-button
          type="submit"
          expand="block"
          [disabled]="answerForm().invalid() || submitting()"
          style="margin: 16px;"
        >
          {{ submitLabel() }}
        </ion-button>
      }
    </form>
  `,
})
export class FormRenderer implements OnInit {
  public readonly definition = input.required<FormDefinitionModel>();
  public readonly submitLabel = input('Absenden');
  public readonly showSubmit = input(true);
  public readonly submitting = input(false);
  public readonly jsToken = input('');
  /** the tenant's category lists — a 'category' field looks its list up here by name */
  public readonly categories = input<CategoryListModel[]>([]);
  /** answers from the page link (`parsePrefillParams`) or saved ones (with `<key>Key` and `<key>Other`), over the defaults; read once, when the controls are built */
  public readonly prefill = input<Record<string, unknown>>({});
  /** the pre-filled keys; a field with `lockWhenPrefilled` among them is shown read-only (spec §8) */
  public readonly lockedKeys = input<string[]>([]);
  /** the values of the implicit fields (`resolveImplicitValues`); a missing key falls back to the field's default */
  public readonly implicitValues = input<Record<string, BaseType>>({});
  /** the «Andere …» labels */
  public readonly otherI18n = input<FieldOtherI18n>(DEFAULT_FIELD_OTHER_I18N);
  /** the derived value that says who the applicant is (`PublicFormDefinition.courseAudience`); a 'course' field takes its audience from it */
  public readonly courseAudience = input<DerivedValue | undefined>();
  /** the announced courses (`PublicFormDefinition.courses`); the renderer shows those that suit the audience */
  public readonly courses = input<PublicCourseOption[]>([]);
  /** the texts of the course choice */
  public readonly courseI18n = input<FieldCourseI18n>(DEFAULT_FIELD_COURSE_I18N);
  /** the page's parameter: fixed answers by field key (`PublicFormDefinition.fixedValues`); those fields are not shown */
  public readonly fixedValues = input<Record<string, string>>({});
  /** the lists of the person / org / resource pickers, by field key */
  public readonly choices = input<Record<string, ModelSelectChoice[]>>({});
  public readonly pickI18n = input<FieldPickI18n>(DEFAULT_FIELD_PICK_I18N);
  public readonly submitted = output<Record<string, unknown>>();
  /** every answer, hidden ones included, after each change — for the builder preview */
  public readonly valueChange = output<Record<string, unknown>>();

  /** whether every answer that counts is valid: once when the form is built, then whenever it changes */
  public readonly validChange = output<boolean>();

  /** a course another section asked to tick (spec 1.166 §8); '' = none */
  public readonly preselectCourse = input<string>('');
  /** the request was applied or dropped — the owner clears it */
  public readonly coursePreselected = output<void>();

  protected readonly sortedFields = computed(() =>
    [...this.definition().fields].filter(f => isKnownFieldType(f.type)).sort((a, b) => a.order - b.order)
  );

  protected readonly honeypotKey = computed(() =>
    this.definition().honeypotKey || 'website'
  );

  /** every answer, hidden ones included — the model of the signal form, and what the derived applicant type is computed from */
  protected readonly answers = signal<Answers>({});
  /**
   * The answers that do not count right now: a hidden field, an «Andere» text whose «Andere» is not
   * picked, the key of a hidden picker. Disabled in the signal form, so they are neither validated
   * nor submitted (hidden means absent).
   */
  private readonly disabledKeys = signal<ReadonlySet<string>>(new Set());
  /** the rules of each answer, by key — built once with the answers */
  private readonly validators = signal<Record<string, FieldValidator[]>>({});

  /** the signal form over the answers: one child per key, with its rules and its disabled state */
  protected readonly answerForm = form(this.answers, (root) => {
    applyEach(root, (answer) => {
      disabled(answer, ({ key }) => this.disabledKeys().has(key()));
      validate(answer, ({ key, value }) => toValidationErrors(fieldErrors(this.validators()[key()] ?? [], value())));
    });
  });

  protected readonly honeypotValue = computed(() => {
    const value = this.answers()[this.honeypotKey()];
    return typeof value === 'string' ? value : '';
  });
  protected readonly jsTokenValue = computed(() => {
    const value = this.answers()['_jsToken'];
    return typeof value === 'string' ? value : '';
  });

  private readonly courseField = computed(() => this.definition().fields.find(f => f.type === 'course'));

  /** the applicant type the server will derive (the same `computeDerivedValues`); undefined until it is known */
  protected readonly courseAudienceValue = computed<string | undefined>(() => {
    const field = this.courseField();
    const derived = this.courseAudience();
    if (field?.type !== 'course' || !derived) return undefined;
    const value = computeDerivedValues([derived], this.definition().fields, this.answers(), this.visibleIds() as Set<string>, getTodayStr())[field.audienceFrom];
    return value ? value : undefined;
  });

  /** the courses that suit the applicant type, sorted by start date */
  protected readonly courseList = computed(() => coursesForAudience(this.courses(), this.courseAudienceValue()));

  /** ids of the fields (and dividers) a visibility rule currently shows; recomputed on every answer */
  protected readonly visibleIds = signal<ReadonlySet<string>>(new Set());

  /** the value a field starts with (link, implicit or default) — and gets back when a rule shows it again */
  private initialValues: Record<string, unknown> = {};
  /** keys shown read-only: pre-filled by the link AND flagged `lockWhenPrefilled` */
  private lockedKeySet: ReadonlySet<string> = new Set();
  /** the `<key>Other` answer keys, by the owning field's key */
  private otherKeys: Record<string, string> = {};
  /** the `<key>Key` answer keys of the pickers (the okey of the picked record), by the owning field's key */
  private keyKeys: Record<string, string> = {};
  /** keys the page fixed (`fixedValues`): held, never shown — read once, when the answers are built */
  private fixedKeySet: ReadonlySet<string> = new Set();
  /** the answers as built in ngOnInit — not reported as a change */
  private builtAnswers: Answers | undefined;
  /** true once ngOnInit built the answers: only then does validity mean anything */
  private readonly isBuilt = signal(false);

  public constructor() {
    // Every change of the answers: work out which fields show, empty and disable what does not count
    // (hidden means absent), then report the settled answers to the builder preview.
    effect(() => {
      const answers = this.answers();
      const fields = this.definition().fields;
      untracked(() => {
        if (!this.builtAnswers) return; // not built yet
        // a write here changes the answers again: the effect runs once more and reports the settled state
        if (this.reconcile(fields)) return;
        if (answers !== this.builtAnswers) this.valueChange.emit(answers);
      });
    });
    // After the effect above, so it sees the settled answers. An effect, never the template or a computed:
    // the owner may set a signal in its handler without changing a value that was already checked.
    effect(() => {
      if (!this.isBuilt()) return;
      const valid = this.answerForm().valid();
      untracked(() => this.validChange.emit(valid));
    });
  }

  /** a ticked course that left the list (the applicant type changed, or it filled up) is unticked */
  private readonly clearCourse = effect(() => {
    const list = this.courseList();
    const field = this.courseField();
    if (!field) return;
    untracked(() => {
      const answers = this.answers();
      const value = answers[field.key];
      if (field.key in answers && typeof value === 'string' && shouldClearCourseChoice(value, list)) this.setAnswer(field.key, '');
    });
  });

  /** ticks the course another section asked for, once it is offered; a full or empty one is dropped */
  private readonly applyPreselect = effect(() => {
    const requested = this.preselectCourse();
    const list = this.courseList();
    const field = this.courseField();
    if (!field || requested === '') return;
    untracked(() => {
      const outcome = resolveCoursePreselect(requested, list);
      if (outcome === 'wait') return;
      if (outcome === 'tick' && field.key in this.answers()) this.setAnswer(field.key, requested);
      this.coursePreselected.emit();
    });
  });

  public ngOnInit(): void {
    const fields = this.definition().fields;
    const prefill = this.prefill();
    const prefilled = new Set(this.lockedKeys());
    // the section's / link's values over the fields' own defaults (an AHV field never resolves — R1)
    const implicit = { ...resolveImplicitValues(fields, undefined, {}), ...this.implicitValues() };
    const inputKeys = inputKeysOf(fields);
    // the page's fixed answers win over the link's: the topic of a contact form on «Junioren» is 'junior'
    const fixed = resolveFixedValues(fields, this.fixedValues());
    const answers: Answers = initialAnswers(fields, startValues(fields, prefill, implicit, fixed));
    const validators: Record<string, FieldValidator[]> = {};
    const disabledKeys = new Set<string>();
    const locked = new Set<string>();
    this.initialValues = { ...answers };
    this.otherKeys = {};
    this.keyKeys = {};
    this.fixedKeySet = new Set(Object.keys(fixed));
    for (const field of fields) {
      // Display-only elements (label, divider) hold no value — no answer, not submitted.
      if (!isInputField(field)) continue;
      // an implicit field is never rendered, never required: a plain holder of the resolved value
      if (field.type === 'implicit') continue;
      if (field.lockWhenPrefilled === true && prefilled.has(field.key) && Object.prototype.hasOwnProperty.call(prefill, field.key)) {
        locked.add(field.key);
      }
      validators[field.key] = [...validatorsFor(field), ...this.pickerValidators(field)];
      // a picker: the okey of the picked record travels as `<key>Key`; never over a real field's key
      if (isModelSelect(field) && !inputKeys.has(modelSelectKeyOf(field))) {
        this.keyKeys[field.key] = modelSelectKeyOf(field);
      }
      // «Andere …»: its text, counted only while «Andere» is picked; never over a real field's key
      if (allowsOther(field) && !inputKeys.has(otherKeyOf(field))) {
        const otherKey = otherKeyOf(field);
        this.otherKeys[field.key] = otherKey;
        validators[otherKey] = [requiredText, otherTextMax];
        disabledKeys.add(otherKey);
      }
    }
    this.lockedKeySet = locked;
    // Honeypot — always empty, no validators
    answers[this.honeypotKey()] = '';
    // JS token — populated reactively by effect in parent
    answers['_jsToken'] = this.jsToken();

    this.reconcileAnswers(fields, answers, disabledKeys);
    this.validators.set(validators);
    this.disabledKeys.set(disabledKeys);
    this.builtAnswers = answers;
    this.answers.set(answers);
    this.isBuilt.set(true);
  }

  /** writes one answer (a new record: the signal form and the effects see the change) */
  protected setAnswer(key: string, value: unknown): void {
    this.answers.update(answers => ({ ...answers, [key]: value }));
  }

  /** the field tree of one answer, for its renderer; undefined for a key without an answer */
  protected answerOf(key: string | undefined): FieldTree<unknown> | undefined {
    if (key === undefined || !(key in this.answers())) return undefined;
    return (this.answerForm as unknown as Record<string, FieldTree<unknown>>)[key];
  }

  /**
   * Brings visibility and the disabled answers in line with the current answers; true when it had to
   * change an answer (the effect then runs again on the new answers).
   */
  private reconcile(fields: Field[]): boolean {
    const answers = { ...this.answers() };
    const disabledKeys = new Set(this.disabledKeys());
    const changed = this.reconcileAnswers(fields, answers, disabledKeys);
    if (!sameSet(disabledKeys, this.disabledKeys())) this.disabledKeys.set(disabledKeys);
    if (changed) this.answers.set(answers);
    return changed;
  }

  /**
   * Hidden means absent: a hidden field is emptied (back to its default) and disabled, so it is neither
   * validated nor submitted; shown again, it starts from its initial value. An «Andere» text counts only
   * while its field is shown and «Andere» is picked, a picker's `<key>Key` only while its field is shown.
   * Works on the given copies; true when an answer changed.
   */
  private reconcileAnswers(fields: Field[], answers: Answers, disabledKeys: Set<string>): boolean {
    let changed = false;
    // a restored value may itself show or hide a later field: repeat until nothing is restored (converges)
    for (let pass = 0; pass <= fields.length; pass++) {
      const visible = this.updateVisibility(fields, answers);
      let restored = false;
      for (const field of fields) {
        if (!isInputField(field) || !(field.key in answers)) continue;
        if (visible.has(field.id)) {
          if (disabledKeys.has(field.key)) {
            // a shown field starts from its initial value again: the link's, the implicit one, or the default
            const initial = this.initialValues[field.key] ?? defaultFor(field);
            answers[field.key] = Array.isArray(initial) ? [...initial] : initial;
            // its picked record and «Andere» text belong to that value ('' unless saved answers had them)
            for (const companion of [this.keyKeys[field.key], this.otherKeys[field.key]]) {
              if (companion) answers[companion] = this.initialValues[companion];
            }
            disabledKeys.delete(field.key);
            changed = restored = true;
          }
        } else if (!disabledKeys.has(field.key)) {
          changed = resetAnswer(answers, field.key, defaultFor(field)) || changed;
          disabledKeys.add(field.key);
        }
      }
      for (const [ownerKey, otherKey] of Object.entries(this.otherKeys)) {
        if (!disabledKeys.has(ownerKey) && isOtherValue(answers[ownerKey])) disabledKeys.delete(otherKey);
        else if (!disabledKeys.has(otherKey)) {
          changed = resetAnswer(answers, otherKey, '') || changed;
          disabledKeys.add(otherKey);
        }
      }
      for (const [ownerKey, keyKey] of Object.entries(this.keyKeys)) {
        if (!disabledKeys.has(ownerKey)) disabledKeys.delete(keyKey);
        else if (!disabledKeys.has(keyKey)) {
          changed = resetAnswer(answers, keyKey, '') || changed;
          disabledKeys.add(keyKey);
        }
      }
      if (!restored) break;
    }
    return changed;
  }

  /**
   * A picker without free text takes only a listed name (the server checks the same). The list is read when the
   * control validates, so a list that arrives later counts; without a list any name is taken (an anonymous person).
   */
  private pickerValidators(field: Field): FieldValidator[] {
    if (!isModelSelect(field) || field.allowCustom === true) return [];
    return [(value: unknown) => {
      const list = this.choices()[field.key] ?? [];
      if (list.length === 0 || typeof value !== 'string' || value.trim() === '') return null;
      return choiceByName(list, value) ? null : { invalidChoice: true };
    }];
  }

  /** the fields a visibility rule shows for these answers (hidden ones count with their reset value) */
  private updateVisibility(fields: Field[], answers: Answers): ReadonlySet<string> {
    const next = getVisibleFieldIds(fields, answers, getTodayStr());
    const current = this.visibleIds();
    if (next.size === current.size && [...next].every(id => current.has(id))) return current;
    this.visibleIds.set(next);
    return next;
  }

  public updateJsToken(token: string): void {
    // not a change of the answers the builder preview cares about: no valueChange
    if (this.builtAnswers) this.builtAnswers = { ...this.builtAnswers, _jsToken: token };
    this.answers.update(answers => ({ ...answers, _jsToken: token }));
  }

  protected categoryOf(field: Field): CategoryListModel | undefined {
    return field.type === 'category' ? pickCategoryList(this.categories(), field.categoryName) : undefined;
  }

  protected isFixed(field: Field): boolean {
    return this.fixedKeySet.has(field.key);
  }

  protected choicesOf(field: Field): ModelSelectChoice[] {
    return isModelSelect(field) ? this.choices()[field.key] ?? [] : [];
  }

  protected keyAnswerOf(field: Field): FieldTree<unknown> | undefined {
    return this.answerOf(this.keyKeys[field.key]);
  }

  protected isLocked(field: Field): boolean {
    return this.lockedKeySet.has(field.key);
  }

  protected otherAnswerOf(field: Field): FieldTree<unknown> | undefined {
    return this.answerOf(this.otherKeys[field.key]);
  }

  protected onSubmit(event: Event): void {
    // no page load: the answers go to the owner
    event.preventDefault();
    if (this.answerForm().invalid()) {
      this.answerForm().markAsTouched();
      return;
    }
    // hidden means absent: the disabled answers are not submitted
    const disabledKeys = this.disabledKeys();
    this.submitted.emit(Object.fromEntries(Object.entries(this.answers()).filter(([key]) => !disabledKeys.has(key))));
  }
}
