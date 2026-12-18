// gather.ts pulls in @okr/shared-util-core's convertDateFormatToString/DateFormat,
// whose barrel also re-exports platform.util.ts (`@angular/common`'s
// isPlatformBrowser). That transitively touches an `@Injectable` (PlatformLocation)
// that needs the Angular JIT compiler to be loaded before anything constructs it —
// see the `testing` skill's "@angular/compiler is not available" note.
import '@angular/compiler';
import { vi } from 'vitest';

// Every callable runs through onSecureCall (spec 1.228 Plan D), which records denials. No spec may reach
// Firestore through that recorder: a vi.mock in a setup file applies to every test file (Vitest docs,
// «Mocking a Module»). denials.spec.ts unmocks it; secure-call.spec.ts takes the real one via vi.importActual.
vi.mock('./src/security/denials', () => ({ recordDenial: vi.fn(async () => undefined) }));

export {};
