// Importing models from @okr/shared-models transitively pulls in @angular/common
// injectables (PlatformLocation) that fall back to JIT; load the compiler for Vitest.
import '@angular/compiler';

import { getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';

getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
