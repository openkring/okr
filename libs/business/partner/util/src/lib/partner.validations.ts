import { staticSuite } from 'vest';

import { LONG_NAME_LENGTH, SHORT_NAME_LENGTH } from '@okr/shared-constants';
import { PartnerModel } from '@okr/shared-models';
import { baseValidations, stringValidations } from '@okr/shared-util-core';

/**
 * `serviceUid`, `lastHeartbeatAt` and `reportedVersion` are NOT validated here because they are
 * not edited here: the heartbeat and the version are written by the ingest Cloud Function, and the
 * uid is pasted from the Firebase console. Validating a field the form does not own would only
 * block a save on data the user cannot fix.
 */
export const partnerValidations = staticSuite(
  (model: PartnerModel, tenants: string, tags: string) => {

    baseValidations(model, tenants, tags);
    stringValidations('name', model.name, LONG_NAME_LENGTH);
    stringValidations('orgKey', model.orgKey);
    stringValidations('serviceUid', model.serviceUid, SHORT_NAME_LENGTH);
  });
