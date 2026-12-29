import { staticSuite } from 'vest';

import { DESCRIPTION_LENGTH, LONG_NAME_LENGTH } from '@okr/shared-constants';
import { MindmapModel } from '@okr/shared-models';
import { baseValidations, stringValidations } from '@okr/shared-util-core';

export const mindmapValidations = staticSuite((model: MindmapModel, tenants: string, tags: string) => {
  baseValidations(model, tenants, tags);
  stringValidations('name', model.name, LONG_NAME_LENGTH);
  stringValidations('description', model.description, DESCRIPTION_LENGTH);
});
