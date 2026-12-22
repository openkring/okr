import { enforce, only, staticSuite, test } from 'vest';

import { RoleName } from '@okr/shared-models';
import { numberValidations, stringValidations } from '@okr/shared-util-core';

export const DRAWING_NAME_MAX_LENGTH = 100;
export const DRAWING_MIN_SIZE = 100;
export const DRAWING_MAX_SIZE = 10000;

const ROLE_MAP: Record<RoleName, true> = {
  anonymous: true,
  registered: true,
  privileged: true,
  contentAdmin: true,
  resourceAdmin: true,
  memberAdmin: true,
  eventAdmin: true,
  treasurer: true,
  admin: true,
  public: true,
  groupAdmin: true,
  kiosk: true,
  tripAdmin: true,
  auditor: true,
  tester: true,
  uhuModerator: true,
};
export const DRAWING_ROLE_NAMES = Object.keys(ROLE_MAP) as RoleName[];

export interface DrawingFormData {
  name: string;
  width: number;
  height: number;
  roleNeeded: string;
  editRoleNeeded: string;
}

export const drawingValidations = staticSuite((model: DrawingFormData, field?: string) => {
  only(field);
  stringValidations('name', model.name, DRAWING_NAME_MAX_LENGTH, 1, true);
  numberValidations('width', model.width, true, DRAWING_MIN_SIZE, DRAWING_MAX_SIZE);
  numberValidations('height', model.height, true, DRAWING_MIN_SIZE, DRAWING_MAX_SIZE);
  test('roleNeeded', 'invalidEnum', () => {
    enforce(DRAWING_ROLE_NAMES.includes(model.roleNeeded as RoleName)).isTruthy();
  });
  test('editRoleNeeded', 'invalidEnum', () => {
    enforce(DRAWING_ROLE_NAMES.includes(model.editRoleNeeded as RoleName)).isTruthy();
  });
});
