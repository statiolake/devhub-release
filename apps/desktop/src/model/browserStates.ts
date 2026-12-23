/** What a Workspace's browser is in, as main has it and a page draws it. */

/** Who has it: an Agent, or the person (they took over, or were asked). */
export type BrowserHolder = "agent" | "person";

/** How a download stands, in Chromium's words. */
export type DownloadState =
  | "progressing"
  | "completed"
  | "cancelled"
  | "interrupted";

/**
 * A page's JavaScript dialog, its ask to stay as it is left (`beforeunload`),
 * or DevHub's own question before a form is sent again (`resend`): the page
 * the person reloads is the answer to one.
 */
export type PageDialogType =
  | "alert"
  | "confirm"
  | "prompt"
  | "beforeunload"
  | "resend";
