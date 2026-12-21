/**
 * macOS's privacy refusals of a file access, told apart from every other
 * failure, in one place (`docs/mac-privacy.md`).
 *
 * macOS guards some places on the disk behind its privacy settings (TCC):
 * the Desktop, Documents and Downloads folders, iCloud Drive, removable and
 * network volumes (System Settings ▸ Privacy & Security ▸ Files and
 * Folders), and the places only Full Disk Access opens (Mail, Safari,
 * Messages, the Trash, ...). The first access asks the person; an answer of
 * "Don't Allow" is kept, and macOS never asks again. From then on every
 * access fails with EPERM ("Operation not permitted"), where an ordinary
 * permission (the owner, the mode bits) fails with EACCES ("Permission
 * denied").
 *
 * So a failure is said to be the privacy settings' only when all three
 * hold: this is a Mac, the failure is EPERM (its errno, or the words a
 * command said for it on its stderr), and the path is in one of those
 * places. Anything else is not claimed: an EPERM elsewhere has causes of
 * its own. Even in one of those places EPERM can have another (a locked
 * file), so the words say "likely".
 *
 * The function is pure: the platform and the home folder are given, never
 * read here.
 */

import { posix } from "node:path";

/** The System Settings pane that holds the switch: Files and Folders, or Full Disk Access. */
export type PrivacyPane = "files_and_folders" | "full_disk_access";

/** The address of each pane in System Settings (`shell.openExternal`). */
export const PRIVACY_PANE_URLS: Readonly<Record<PrivacyPane, string>> = {
  files_and_folders:
    "x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders",
  full_disk_access:
    "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles",
};

/** Each pane's name as System Settings shows it, under プライバシーとセキュリティ. */
export const PRIVACY_PANE_NAMES: Readonly<Record<PrivacyPane, string>> = {
  files_and_folders: "ファイルとフォルダ",
  full_disk_access: "フルディスクアクセス",
};

/** What DevHub was doing for the person when it was refused, by name. */
export const PRIVACY_FEATURES = {
  editor: "エディタ",
  file_tree: "ファイルツリー",
  drop: "ファイルのドロップ",
  workspace_picker: "ワークスペースの検索",
  browser_file: "内蔵ブラウザ",
  scratch: "今日の Scratch",
} as const;

export type PrivacyFeature = keyof typeof PRIVACY_FEATURES;

/** A place macOS refused DevHub, as the notice says it. */
export interface PrivacyRefusal {
  /** The guarded place's own folder: one notice per place (its key). */
  readonly place: string;
  /** The place, as the person knows it (「ダウンロード」フォルダ). */
  readonly name: string;
  /** `place` with the home folder as `~`. */
  readonly shown: string;
  readonly pane: PrivacyPane;
  /** The switch to turn on in the pane: its name there, for Files and Folders. */
  readonly toggle?: string;
}

interface GuardedPlace {
  /** Under the home folder. */
  readonly under: string;
  readonly name?: string;
  readonly pane: PrivacyPane;
  readonly toggle?: string;
}

/** The places under the home folder macOS guards, and the switch for each. */
const GUARDED_IN_HOME: readonly GuardedPlace[] = [
  {
    under: "Desktop",
    name: "「デスクトップ」フォルダ",
    pane: "files_and_folders",
    toggle: "デスクトップフォルダ",
  },
  {
    under: "Documents",
    name: "「書類」フォルダ",
    pane: "files_and_folders",
    toggle: "書類フォルダ",
  },
  {
    under: "Downloads",
    name: "「ダウンロード」フォルダ",
    pane: "files_and_folders",
    toggle: "ダウンロードフォルダ",
  },
  {
    under: "Library/Mobile Documents",
    name: "iCloud Drive",
    pane: "files_and_folders",
    toggle: "iCloud Drive",
  },
  // Full Disk Access only: what another app keeps of the person.
  { under: ".Trash", name: "ゴミ箱", pane: "full_disk_access" },
  { under: "Library/Mail", pane: "full_disk_access" },
  { under: "Library/Messages", pane: "full_disk_access" },
  { under: "Library/Safari", pane: "full_disk_access" },
  { under: "Library/Cookies", pane: "full_disk_access" },
  { under: "Library/Calendars", pane: "full_disk_access" },
  { under: "Library/HomeKit", pane: "full_disk_access" },
  { under: "Library/IdentityServices", pane: "full_disk_access" },
  { under: "Library/Metadata/CoreSpotlight", pane: "full_disk_access" },
  { under: "Library/PersonalizedSearch", pane: "full_disk_access" },
  { under: "Library/Suggestions", pane: "full_disk_access" },
  {
    under: "Library/Application Support/AddressBook",
    pane: "full_disk_access",
  },
  {
    under: "Library/Application Support/CallHistoryDB",
    pane: "full_disk_access",
  },
  {
    under: "Library/Application Support/com.apple.TCC",
    pane: "full_disk_access",
  },
  { under: "Library/Containers/com.apple.mail", pane: "full_disk_access" },
  { under: "Library/Containers/com.apple.Safari", pane: "full_disk_access" },
];

/** Removable and network volumes are mounted here, one folder each. */
const VOLUMES = "/Volumes";

/** Whether `path` is `folder` or inside it. */
function within(path: string, folder: string): boolean {
  return path === folder || path.startsWith(`${folder}/`);
}

/** `path` with the home folder written `~`. */
function homeShown(path: string, home: string): string {
  return within(path, home) ? `~${path.slice(home.length)}` : path;
}

/**
 * Whether the failure is EPERM: its errno (`code`, on it or on what it was
 * caused by), or the words a command said for it (`Operation not
 * permitted`, macOS's strerror of EPERM). EACCES is not.
 */
export function isOperationNotPermitted(failure: unknown): boolean {
  for (let at = failure, depth = 0; depth < 8; depth++) {
    if (typeof at === "string") return at.includes("Operation not permitted");
    if (typeof at !== "object" || at === null) return false;
    const { code, message, cause } = at as {
      code?: unknown;
      message?: unknown;
      cause?: unknown;
    };
    if (code === "EPERM") return true;
    if (
      typeof message === "string" &&
      message.includes("Operation not permitted")
    )
      return true;
    at = cause;
  }
  return false;
}

/** The path a failure names (an errno's `path`, a runtime's file error), if any. */
export function pathOfFailure(failure: unknown): string | undefined {
  for (let at = failure, depth = 0; depth < 8; depth++) {
    if (typeof at !== "object" || at === null) return undefined;
    const { path, cause } = at as { path?: unknown; cause?: unknown };
    if (typeof path === "string" && path !== "") return path;
    at = cause;
  }
  return undefined;
}

/** The guarded place `path` is in, or `undefined` when it is in none. */
export function guardedPlace(
  path: string,
  home: string,
): PrivacyRefusal | undefined {
  if (!posix.isAbsolute(path) || !posix.isAbsolute(home)) return undefined;
  const at = posix.normalize(path).replace(/\/+$/u, "") || "/";
  const homeAt = posix.normalize(home).replace(/\/+$/u, "");
  for (const one of GUARDED_IN_HOME) {
    const place = posix.join(homeAt, one.under);
    if (!within(at, place)) continue;
    const shown = homeShown(place, homeAt);
    return {
      place,
      name: one.name ?? shown,
      shown,
      pane: one.pane,
      ...(one.toggle === undefined ? {} : { toggle: one.toggle }),
    };
  }
  if (within(at, VOLUMES) && at !== VOLUMES) {
    const volume = at.slice(VOLUMES.length + 1).split("/")[0] ?? "";
    const place = posix.join(VOLUMES, volume);
    return {
      place,
      name: `ボリューム「${volume}」`,
      shown: place,
      pane: "files_and_folders",
      toggle: "リムーバブルボリューム」または「ネットワークボリューム",
    };
  }
  return undefined;
}

/**
 * The privacy refusal `failure` is, or `undefined` when it is not one: on
 * a Mac, EPERM, in a guarded place. `path` is the operation's own, used
 * when the failure names none.
 */
export function privacyRefusal(
  failure: unknown,
  where: {
    readonly platform: string;
    readonly home: string;
    readonly path?: string;
  },
): PrivacyRefusal | undefined {
  if (where.platform !== "darwin") return undefined;
  if (!isOperationNotPermitted(failure)) return undefined;
  const path = pathOfFailure(failure) ?? where.path;
  if (path === undefined) return undefined;
  return guardedPlace(path, where.home);
}

/** The notice's key: one per place, standing while it is refused. */
export function privacyNoticeKey(refusal: PrivacyRefusal): string {
  return `mac-privacy:${refusal.place}`;
}

/** The label of the notice's button, which opens the pane in System Settings. */
export const OPEN_PRIVACY_SETTINGS_LABEL = "システム設定を開く";

/** What the notice says: what was refused, why, and how to allow it. */
export function privacyNoticeWords(
  refusal: PrivacyRefusal,
  feature: PrivacyFeature,
): { readonly summary: string; readonly detail: string } {
  const where =
    refusal.name === refusal.shown
      ? refusal.shown
      : `${refusal.name} (${refusal.shown})`;
  const pane = PRIVACY_PANE_NAMES[refusal.pane];
  const how =
    refusal.pane === "files_and_folders"
      ? `システム設定 ▸ プライバシーとセキュリティ ▸ ${pane} で、DevHub の「${refusal.toggle ?? refusal.name}」をオンにしてください。`
      : `システム設定 ▸ プライバシーとセキュリティ ▸ ${pane} で DevHub をオンにしてください。変更を反映するには DevHub の再起動が必要なことがあります。`;
  return {
    // A path is set apart by a space, as in every notice; a 「」 needs none.
    summary: `${PRIVACY_FEATURES[feature]}が${where.startsWith("「") ? "" : " "}${where} にアクセスできませんでした。`,
    detail: [
      "macOS のプライバシー設定で、DevHub にこの場所へのアクセスが許可されていないためと思われます。",
      "確認のダイアログで一度「許可しない」を選ぶと、macOS はその後もう尋ねません。",
      how,
      "許可したあと DevHub に戻ると、この通知は閉じます。",
    ].join("\n"),
  };
}
