/**
 * macOS's privacy refusals of a file access, told apart from every other
 * failure (`docs/mac-privacy.md`, "How a refusal is told apart").
 *
 * Pure: the platform and the home folder are given, never read here.
 */

import { FILES_NAME } from "./editorSession.js";
import { saysErrno } from "./errnoSaid.js";
import { isRecord } from "./record.js";
import { joined } from "./japaneseSpacing.js";
import { posix } from "node:path";
import {
  PRIVACY_PANE_NAMES,
  privacyPath,
  type PrivacyPane,
} from "./privacyPanes.js";
import { isWithin, pathBelow } from "./pathWithin.js";
import { abbreviateHome } from "./location.js";
import type { Wording } from "./notice.js";
import { tidyPath, isAbsolutePath } from "./pathNames.js";
import { causesOf } from "./causesOf.js";

export const PRIVACY_FEATURES = {
  editor: "エディタ",
  file_tree: FILES_NAME,
  drop: "ファイルのドロップ",
  workspace_picker: "ワークスペースの検索",
  browser_file: "内蔵ブラウザ",
  scratch: "今日の Scratch",
} as const;

export type PrivacyFeature = keyof typeof PRIVACY_FEATURES;

interface PrivacySwitch {
  readonly pane: PrivacyPane;
  /** The switch's name in the pane, for Files and Folders. */
  readonly toggle?: string;
}

export interface PrivacyRefusal extends PrivacySwitch {
  /** The guarded place's own folder. */
  readonly place: string;
  /** 「ダウンロード」フォルダ. */
  readonly name: string;
  /** `place` with the home folder as `~`. */
  readonly shown: string;
}

interface GuardedPlace extends PrivacySwitch {
  /** Under the home folder. */
  readonly under: string;
  readonly name?: string;
}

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

/** One folder each. */
const VOLUMES = "/Volumes";

/**
 * By its errno (`code`, on it or on what it was caused by), or by the words a
 * command said for it, macOS's strerror of EPERM.
 */
export function isOperationNotPermitted(failure: unknown): boolean {
  for (const at of causesOf(failure)) {
    if (typeof at === "string") return saysErrno(at, "EPERM");
    if (!isRecord(at)) return false;
    const { code, message } = at as { code?: unknown; message?: unknown };
    if (code === "EPERM") return true;
    if (typeof message === "string" && saysErrno(message, "EPERM")) return true;
  }
  return false;
}

/** An errno's `path`, a runtime's file error's. */
export function pathOfFailure(failure: unknown): string | undefined {
  for (const at of causesOf(failure)) {
    if (!isRecord(at)) return undefined;
    const { path } = at as { path?: unknown };
    if (typeof path === "string" && path !== "") return path;
  }
  return undefined;
}

export function guardedPlace(
  path: string,
  home: string,
): PrivacyRefusal | undefined {
  if (!isAbsolutePath(path) || !isAbsolutePath(home)) return undefined;
  const at = tidyPath(path);
  const homeAt = tidyPath(home);
  for (const one of GUARDED_IN_HOME) {
    const place = posix.join(homeAt, one.under);
    if (!isWithin(at, place)) continue;
    const shown = abbreviateHome(place, homeAt);
    return {
      place,
      name: one.name ?? shown,
      shown,
      pane: one.pane,
      ...(one.toggle === undefined ? {} : { toggle: one.toggle }),
    };
  }
  const [volume] = pathBelow(at, VOLUMES)?.split("/") ?? [];
  if (volume) {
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

/** `path` is the operation's own, used when the failure names none. */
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

/** One per place, standing while it is refused. */
export function privacyNoticeKey(refusal: PrivacyRefusal): string {
  return `mac-privacy:${refusal.place}`;
}

export const OPEN_PRIVACY_SETTINGS_LABEL = "システム設定を開く";

export function privacyNoticeWords(
  refusal: PrivacyRefusal,
  feature: PrivacyFeature,
): Wording {
  const where =
    refusal.name === refusal.shown
      ? refusal.shown
      : `${refusal.name}（${refusal.shown}）`;
  const pane = privacyPath(PRIVACY_PANE_NAMES[refusal.pane]);
  const how =
    refusal.pane === "files_and_folders"
      ? `${pane} で、DevHub の「${refusal.toggle ?? refusal.name}」をオンにしてください。`
      : `${pane} で DevHub をオンにしてください。変更を反映するには DevHub の再起動が必要なことがあります。`;
  return {
    summary: joined(
      `${PRIVACY_FEATURES[feature]}が`,
      where,
      "にアクセスできませんでした。",
    ),
    detail: [
      "macOS のプライバシー設定で、DevHub にこの場所へのアクセスが許可されていないためと思われます。",
      "確認のダイアログで一度「許可しない」を選ぶと、macOS はその後もう尋ねません。",
      how,
      "許可したあと DevHub に戻ると、この通知は閉じます。",
    ].join("\n"),
  };
}
