/** Catalogue block id of the video calls (spec 1.187). Paid add-on `videokonferenzen`. */
export const VIDEO_FEATURE_ID = 'video';

/** How long an unanswered call rings before it counts as missed. */
export const VIDEO_RING_TIMEOUT_MS = 45_000;

/** Hard end of a call and lifetime of its join pass. */
export const VIDEO_CALL_MAX_MS = 6 * 3600_000;

/** A chat room rings at most this many other members; bigger rooms get the join notice instead. */
export const VIDEO_CHAT_RING_LIMIT = 8;

/**
 * Fail-closed gate: video is on only when `AppConfig.enabledFeatures` is an array that contains
 * `'video'`. Unlike the catalogue default (a legacy config without the field runs every block),
 * a missing field must NOT grant this paid add-on.
 */
export function isVideoEnabledIn(enabledFeatures: unknown): boolean {
  return Array.isArray(enabledFeatures) && enabledFeatures.includes(VIDEO_FEATURE_ID);
}
