// The remote adapter imports @okr/shared-util-core (getSystemQuery, isValidAt), whose barrel also
// re-exports platform.util.ts (`@angular/common`'s isPlatformBrowser). That transitively touches an
// `@Injectable` that needs the Angular JIT compiler loaded first — see the `testing` skill's
// "@angular/compiler is not available" note. Test-time only: the esbuild bundle tree-shakes it.
import '@angular/compiler';

export {};
