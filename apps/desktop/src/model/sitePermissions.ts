/**
 * What a site may be allowed (`docs/browser.md`, "Permissions"), in the
 * person's words: Electron's names of permissions are never shown. A name
 * Chromium brings that is not here is said as that, with its own name, since
 * nothing else tells the person what they would allow.
 */

/**
 * A page's downloads, asked of the person as a site's permission
 * (`main/browser/session.ts`): the permission's name in a prompt, and
 * where what they said for good is kept.
 */
export const DOWNLOAD_PERMISSION = "download";

/**
 * What a page's `media` asks for, each a permission of its own: Chromium
 * asks for a camera and a microphone by one name, and a person may want to
 * give one and not the other.
 */
export const CAMERA_PERMISSION = "camera";
export const MICROPHONE_PERMISSION = "microphone";

/** The two as devices, which one question may name together. */
const DEVICES: Readonly<Record<string, string>> = {
  [CAMERA_PERMISSION]: "カメラ",
  [MICROPHONE_PERMISSION]: "マイク",
};

const WORDS: Readonly<Record<string, string>> = {
  [DOWNLOAD_PERMISSION]: "ファイルのダウンロード",
  geolocation: "位置情報の取得",
  "display-capture": "画面の録画",
  "clipboard-read": "クリップボードの読み取り",
  midi: "MIDI 機器の使用",
  midiSysex: "MIDI 機器の制御",
  hid: "入力機器（HID）への接続",
  serial: "シリアルポートへの接続",
  usb: "USB 機器への接続",
  "idle-detection": "離席しているかどうかの検知",
  "speaker-selection": "音声の出力先の選択",
  mediaKeySystem: "保護されたコンテンツの再生",
  fileSystem: "ファイルの読み書き",
};

/** What `permissions` let a site do, as a noun phrase: 「位置情報の取得」, 「カメラとマイクの使用」. */
export function sitePermissionWords(permissions: readonly string[]): string {
  const devices = permissions.flatMap((one) => DEVICES[one] ?? []);
  return [
    ...(devices.length === 0 ? [] : [`${devices.join("と")}の使用`]),
    ...permissions
      .filter((one) => DEVICES[one] === undefined)
      .map((one) => WORDS[one] ?? `ブラウザの機能「${one}」の使用`),
  ].join("と");
}

/** An answer for good to what a site asked. */
export interface KeptPermission {
  readonly site: string;
  readonly permission: string;
  readonly allowed: boolean;
}
