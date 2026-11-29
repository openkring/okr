import type { Type } from '@angular/core';

import type { JitsiCallModal } from './jitsi-call.modal';
import type { VideoCallLinkPage } from './video-call-link.page';

/**
 * Loader of the call view (lazy-loading skill, rule 3). Stores and launchers import this barrel statically;
 * an `import('@okr/video-feature')` would load nothing lazily. This relative import gives the modal its own
 * chunk; the Jitsi IFrame API itself is a script tag loaded only when a call starts.
 */
export async function loadJitsiCallModal(): Promise<Type<JitsiCallModal>> {
  return (await import('./jitsi-call.modal')).JitsiCallModal;
}

/**
 * Loader of the call link page `/call/<callId>` for the route table: the barrel is in the eager bundle (ringing host),
 * so the route goes through this relative import to give the page its own chunk.
 */
export async function loadVideoCallLinkPage(): Promise<Type<VideoCallLinkPage>> {
  return (await import('./video-call-link.page')).VideoCallLinkPage;
}
