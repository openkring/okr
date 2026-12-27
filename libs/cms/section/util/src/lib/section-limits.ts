import { COMMENT_LENGTH } from '@okr/shared-constants';

/*
 * Limits that both the Vest suites and the section components read. They live here, not in the
 * *.validations.ts files: a validations file runs `staticSuite(...)` at load, so importing a
 * constant from it loads vest (and the suite) into the startup bundle.
 */

/**
 * The subtitle is a lead sentence, often two or three lines (the seeded bkaiser.com sections run to 320
 * characters, spec 1.214); section-configuration renders it as a textarea bound to this constant.
 */
export const SECTION_SUBTITLE_LENGTH = COMMENT_LENGTH;

/** icon size in px of a new button, and of a button whose icon carries none; same as ICON_CONFIG_SHAPE.size */
export const DEFAULT_BUTTON_ICON_SIZE = 40;

/** At most this many top-level blocks per article (spec 1.173 §10). */
export const ARTICLE_BLOCKS_MAX = 50;
