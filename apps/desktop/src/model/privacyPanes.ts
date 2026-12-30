/*
 * The two panes of macOS's System Settings that hold its privacy switches
 * (`docs/mac-privacy.md`), by name and address: a page may load it.
 */

import { menuPath } from "./menuPath.js";

export type PrivacyPane = "files_and_folders" | "full_disk_access";

/** `list` is what macOS's own addresses call the pane. */
export const privacyPaneUrl = (list: string): string =>
  `x-apple.systempreferences:com.apple.preference.security?Privacy_${list}`;

export const PRIVACY_PANE_URLS: Readonly<Record<PrivacyPane, string>> = {
  files_and_folders: privacyPaneUrl("FilesAndFolders"),
  full_disk_access: privacyPaneUrl("AllFiles"),
};

export const privacyPath = (pane: string): string =>
  menuPath("システム設定", "プライバシーとセキュリティ", pane);

/** As System Settings shows them. */
export const PRIVACY_PANE_NAMES: Readonly<Record<PrivacyPane, string>> = {
  files_and_folders: "ファイルとフォルダ",
  full_disk_access: "フルディスクアクセス",
};

/** The title of the command that opens `pane`, too. */
export const openPrivacyPane = (pane: PrivacyPane): string =>
  `macOS の「${PRIVACY_PANE_NAMES[pane]}」設定を開く`;
