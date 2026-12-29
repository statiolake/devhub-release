/*
 * The two panes of macOS's System Settings that hold its privacy switches
 * (`docs/mac-privacy.md`), by name and address: a page may load it.
 */

import { menuPath } from "./menuPath.js";

/** The System Settings pane that holds the switch: Files and Folders, or Full Disk Access. */
export type PrivacyPane = "files_and_folders" | "full_disk_access";

/** The address of the pane of System Settings whose list is `list`, as macOS names it. */
export const privacyPaneUrl = (list: string): string =>
  `x-apple.systempreferences:com.apple.preference.security?Privacy_${list}`;

/** The address of each pane in System Settings (`shell.openExternal`). */
export const PRIVACY_PANE_URLS: Readonly<Record<PrivacyPane, string>> = {
  files_and_folders: privacyPaneUrl("FilesAndFolders"),
  full_disk_access: privacyPaneUrl("AllFiles"),
};

/** Where System Settings keeps whether an app may reach what `pane` is of, as running text names it. */
export const privacyPath = (pane: string): string =>
  menuPath("システム設定", "プライバシーとセキュリティ", pane);

/** Each pane's name as System Settings shows it, under プライバシーとセキュリティ. */
export const PRIVACY_PANE_NAMES: Readonly<Record<PrivacyPane, string>> = {
  files_and_folders: "ファイルとフォルダ",
  full_disk_access: "フルディスクアクセス",
};
