import { CongratsDesign, CongratsModel, CongratsSound } from '@okr/shared-models';

/** The occasions a new card can start from. */
export const CONGRATS_STARTERS = ['birthday', 'anniversary', 'wedding', 'thanks'] as const;
export type CongratsStarter = (typeof CONGRATS_STARTERS)[number];

const LOOKS: Record<CongratsStarter, { design: CongratsDesign; sound: CongratsSound }> = {
  birthday: { design: 'balloons', sound: 'birthday' },
  anniversary: { design: 'fireworks', sound: 'fanfare' },
  wedding: { design: 'hearts', sound: 'musicbox' },
  thanks: { design: 'stars', sound: 'musicbox' },
};

/** The card with the texts, the animation and the music of an occasion; everything else stays. */
export function applyStarter(card: CongratsModel, starter: CongratsStarter, texts: { title: string; text: string }): CongratsModel {
  return { ...card, ...texts, ...LOOKS[starter] };
}
