import { Injector, runInInjectionContext } from '@angular/core';
import { Router } from '@angular/router';
import { MenuController, ModalController } from '@ionic/angular';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AppNavigationService, PROFILE_URL } from './app-navigation.service';

vi.mock('@ionic/angular', () => ({ MenuController: class {}, ModalController: class {} }));

describe('AppNavigationService.openProfile', () => {
  const router = { url: '', navigateByUrl: vi.fn() };
  const menuController = { close: vi.fn() };
  let service: AppNavigationService;

  beforeEach(() => {
    vi.clearAllMocks();
    const injector = Injector.create({ providers: [
      { provide: Router, useValue: router },
      { provide: MenuController, useValue: menuController },
      { provide: ModalController, useValue: {} },
    ] });
    service = runInInjectionContext(injector, () => new AppNavigationService());
  });

  it('opens the profile page, and its close button returns to where the user was', async () => {
    router.url = '/calevent/all/c-events?view=grid';
    await service.openProfile();
    expect(router.navigateByUrl).toHaveBeenLastCalledWith(PROFILE_URL);
    service.back();
    expect(router.navigateByUrl).toHaveBeenLastCalledWith('/calevent/all/c-events?view=grid');
  });

  it('keeps the way back when the profile is already open', async () => {
    router.url = '/private/dashboard';
    await service.openProfile();
    router.url = `${PROFILE_URL}?x=1`;
    await service.openProfile();
    expect(router.navigateByUrl).toHaveBeenCalledTimes(1);
    expect(service.getLinkHistory()).toEqual(['/private/dashboard', PROFILE_URL]);
  });

  it('closes the side menu the avatar was tapped in', async () => {
    router.url = '/private/dashboard';
    await service.openProfile();
    expect(menuController.close).toHaveBeenCalledWith('main');
  });
});
