/**
 * The parts and marks of an answer of `devhub browser` that the skill on it
 * names too: what is printed and what an Agent is told to look for are one.
 */

/** The part that says what the page waits for (a dialog, a file choice). */
export const MODAL_PART = "Modal state";
/** The part that says what became of its downloads. */
export const DOWNLOADS_PART = "Downloads";
/** The line that says where the page is. */
export const PAGE_URL_LINE = "Page URL";
/** The mark of a page's dialog in `MODAL_PART`. */
export const DIALOG_MARK = "[ダイアログ]";
/** What a tab is that no page was loaded into since DevHub started. */
export const TAB_NOT_LOADED = "未読み込み";
/** What a script or a CDP client is told of what is not there. */
export const NOT_IN_DEVHUBS_BROWSER = "DevHub のブラウザでは使えない";
