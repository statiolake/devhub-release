/*
 * The two panes of macOS's System Settings that hold its privacy switches
 * (`docs/mac-privacy.md`), by name and address: a page may load it.
 */

/** The System Settings pane that holds the switch: Files and Folders, or Full Disk Access. */
export type PrivacyPane = "files_and_folders" | "full_disk_access";

/** The address of each pane in System Settings (`shell.openExternal`). */
export const PRIVACY_PANE_URLS: Readonly<Record<PrivacyPane, string>> = {
  files_and_folders:
    "x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders",
  full_disk_access:
    "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles",
};

/** Where System Settings keeps what an app may reach. */
export const PRIVACY_SETTINGS = "システム設定 ▸ プライバシーとセキュリティ";

/** Each pane's name as System Settings shows it, under プライバシーとセキュリティ. */
export const PRIVACY_PANE_NAMES: Readonly<Record<PrivacyPane, string>> = {
  files_and_folders: "ファイルとフォルダ",
  full_disk_access: "フルディスクアクセス",
};
