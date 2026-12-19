/**
 * Files between an Agent and a page in DevHub's browser (`docs/browser.md`,
 * "Files: downloads and uploads"): the one list of what a Workspace's
 * "ファイル送信" choices are, with what each does — the status bar's
 * choices and the Agents' refusals say them from it — and where an
 * Agent's downloads are kept.
 *
 * Sending a file to a page is apart from the mode (Full · Secret Only ·
 * Off): the mode says which tabs an Agent reaches, this says whether a
 * file of the person's leaves for a site without them seeing which.
 */

import { DEVHUB_FOLDER } from "./devhubFolder.js";

/** Whether a file an Agent names for a page is the person's to approve each time, or the Agent's to send. */
export type BrowserFileSending = "ask" | "agent";

export const BROWSER_FILE_SENDING: readonly {
  readonly sending: BrowserFileSending;
  readonly label: string;
  readonly hint: string;
}[] = [
  {
    sending: "ask",
    label: "送る前に確かめる",
    hint: "エージェントがページに送るファイルを、毎回あなたが確かめてから送る。別のファイルを選ぶこともできる。",
  },
  {
    sending: "agent",
    label: "確かめずに送る",
    hint: "エージェントが指定したファイルを、確かめずに送る。送れるのはワークスペースのフォルダの中のファイルだけ。",
  },
];

/** What every Workspace starts with, at every start of DevHub. */
export const DEFAULT_FILE_SENDING: BrowserFileSending = "ask";

/** What the choices are of, where they stand in the status bar. */
export const FILE_SENDING_LEAD = "ファイル送信";

/** A choice's label: `送る前に確かめる`. */
export function fileSendingLabel(sending: BrowserFileSending): string {
  const found = BROWSER_FILE_SENDING.find((one) => one.sending === sending);
  if (found === undefined) throw new Error(`no file sending ${sending}`);
  return found.label;
}

/**
 * Where a download of an Agent's act is saved, relative to its Workspace's
 * folder: beside the Workspace's own DevHub files (`model/devhubFolder.ts`:
 * kept out of git).
 */
export const AGENT_DOWNLOADS = `${DEVHUB_FOLDER}/downloads`;
