import { ProspectModel } from '@okr/shared-models';
import type { StageOption } from './prospect-categories';
import { isStageChangeable, prospectStage, sortByNextStep } from './prospect.util';

export interface ProspectBoardColumn {
  stage: StageOption;
  prospects: ProspectModel[];
}

/**
 * Kanban columns: every visible stage, plus a hidden stage that still holds a lead. Withdrawn and archived
 * leads are left out; cards are ordered by next step.
 */
export function prospectBoard(ps: ProspectModel[], options: StageOption[]): ProspectBoardColumn[] {
  const live = ps.filter((p) => isStageChangeable(p));
  return options
    .map((stage) => ({
      stage,
      prospects: sortByNextStep(live.filter((p) => prospectStage(p) === stage.key)),
    }))
    .filter((c) => !c.stage.hidden || c.prospects.length > 0);
}

/** A card may be dragged to another column only while the agent may act on the lead. */
export function canDrag(p: ProspectModel): boolean {
  return isStageChangeable(p);
}
