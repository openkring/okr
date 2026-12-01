/**
 * Entries of the shared `c-contentpage` context menu that only the content page can serve:
 * `files-add` uploads into an album section (it needs the page's hidden file input and an
 * `addFiles` handler), `advent-preview` toggles an advent section's preview (`togglePreview`).
 *
 * The page dispatcher hands the same context menu to every page type, so the dashboard, blog
 * and files pages must hide these two themselves — they handle neither action, and showing
 * them there only offers a click that does nothing. The content page hides them per section
 * instead (only without an album / advent section), see `ContentPage.hiddenMenuItems`.
 */
export const CONTENT_PAGE_ONLY_MENU_ITEMS: readonly string[] = ['files-add', 'advent-preview'];
