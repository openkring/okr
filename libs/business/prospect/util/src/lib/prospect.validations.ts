import { enforce, omitWhen, staticSuite, test } from 'vest';

import { DESCRIPTION_LENGTH, NAME_LENGTH, SHORT_NAME_LENGTH, URL_LENGTH } from '@okr/shared-constants';
import { ProspectModel } from '@okr/shared-models';
import { baseValidations, isRenderableStoreDate, stringValidations } from '@okr/shared-util-core';

const PFX = '@business/prospect/util.validation.';

/** `http(s)://` followed by at least one host character. */
const HTTP_URL = /^https?:\/\/[^\s/?#]+[^\s]*$/i;

/**
 * `segment`, `stage` and `source` are selectors / function-written values: validity is membership
 * in a list, so they carry no length cap (building-forms rule 1). `enrichedAt`, `summary` and
 * `summaryAt` are written by the agent and never edited here.
 */
export const prospectValidations = staticSuite(
  (model: ProspectModel, tenants: string, tags: string) => {
    baseValidations(model, tenants, tags);
    stringValidations('name', model.name, NAME_LENGTH, 0, true);
    stringValidations('contactName', model.contactName, NAME_LENGTH);
    stringValidations('nextStep', model.nextStep, DESCRIPTION_LENGTH);
    stringValidations('city', model.city, SHORT_NAME_LENGTH);
    stringValidations('orgSize', model.orgSize, SHORT_NAME_LENGTH);
    stringValidations('lostReason', model.lostReason, DESCRIPTION_LENGTH);

    omitWhen(model.stage !== 'lost', () => {
      test('lostReason', PFX + 'lostReasonRequired', () => {
        enforce((model.lostReason ?? '').trim()).isNotEmpty();
      });
    });

    omitWhen(!model.nextStepDate, () => {
      test('nextStepDate', PFX + 'nextStepDate', () => {
        enforce(isRenderableStoreDate(model.nextStepDate)).isTruthy();
      });
    });

    // milestones (spec 1.209 §4.7): effort is a number of days, both dates are valid StoreDates when set
    for (const m of model.milestones ?? []) {
      test(`milestone.${m.kind}.effortDays`, PFX + 'milestoneEffort', () => {
        enforce(Number.isFinite(m.effortDays) && m.effortDays >= 0).isTruthy();
      });
      omitWhen(!m.dueDate, () => {
        test(`milestone.${m.kind}.dueDate`, PFX + 'milestoneDate', () => {
          enforce(isRenderableStoreDate(m.dueDate)).isTruthy();
        });
      });
      omitWhen(!m.doneDate, () => {
        test(`milestone.${m.kind}.doneDate`, PFX + 'milestoneDate', () => {
          enforce(isRenderableStoreDate(m.doneDate)).isTruthy();
        });
      });
    }

    stringValidations('website', model.website, URL_LENGTH);
    omitWhen(!model.website, () => {
      test('website', PFX + 'website', () => {
        enforce(HTTP_URL.test(model.website)).isTruthy();
      });
    });
  });
