import type { Type } from '@angular/core';

import type { JitsiCallModal } from './jitsi-call.modal';

/**
 * Loader of the call view (lazy-loading skill, rule 3). Stores and launchers import this barrel statically;
 * an `import('@okr/video-feature')` would load nothing lazily. This relative import gives the modal its own
 * chunk; the Jitsi IFrame API itself is a script tag loaded only when a call starts.
 */
export async function loadJitsiCallModal(): Promise<Type<JitsiCallModal>> {
  return (await import('./jitsi-call.modal')).JitsiCallModal;
}
