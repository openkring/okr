/**
 * Where the keyboard focus goes when a guest opens or closes a page or the album, so that keyboard and screen reader
 * follow: to the heading of what opened, then back to the button of the overview that opened it. Pure; the page moves it.
 */
export class GuestFocus {
  private current = '';
  /** What was opened from the overview; a page may have led to others since. */
  private opener = '';

  /** `open`: a name for the open page or album, '' for the overview, undefined while nothing is loaded. undefined = leave the focus. */
  public moveTo(open: string | undefined): 'heading' | { opener: string } | undefined {
    if (open === undefined || open === this.current) return undefined;
    const before = this.current;
    this.current = open;
    if (open === '') return { opener: this.opener };
    if (before === '') this.opener = open;
    return 'heading';
  }
}
