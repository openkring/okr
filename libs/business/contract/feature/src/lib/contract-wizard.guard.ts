/** A page that may ask before it is left. */
interface LeavablePage {
  canLeave?: () => boolean | Promise<boolean>;
}

/** Asks before the contract wizard is left with entries that are not saved (spec 1.246). */
export const contractWizardLeaveGuard = (page: LeavablePage | null | undefined): boolean | Promise<boolean> => page?.canLeave?.() ?? true;
