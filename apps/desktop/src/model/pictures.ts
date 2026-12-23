/**
 * The pictures DevHub knows: the one table. Each is drawn wherever a picture
 * is (Chromium decodes every one), and told by its own bytes, never by what
 * its name or the clipboard calls it.
 *
 * Every road a picture comes in by goes by it: pasted, dropped or picked into
 * a message (`shell/conversation/attachedImages.ts`, the phone's too),
 * `--attach` (`main/orchestrator/attachments.ts`) and a path a body names
 * (`main/orchestrator/escalationFiles.ts`). What is not in it is refused with
 * the same words (`notAPicture`). What is, and is on its way to an Agent
 * whose CLI may not read it, goes as a PNG the page makes of it (`sentAsIs`).
 */

import type { GuiAgentKind } from "./agentProfile.js";

export interface PictureKind {
  /** What it is called to the person. */
  readonly name: string;
  readonly mediaType: string;
  /** How a file of it ends, the usual one first. */
  readonly endings: readonly [string, ...string[]];
  readonly matches: (bytes: Uint8Array) => boolean;
  /**
   * The CLIs that read it as an image, by their vendors' public docs:
   * Claude's vision guide (JPEG, PNG, GIF, WebP; the first frame of an
   * animation), OpenAI's images guide (PNG, JPEG, WebP and a GIF only when it
   * does not move), OpenCode's attachments page and Cursor's staff on its API
   * (PNG, JPEG, GIF, WebP). An ACP agent says only that it takes images: it
   * is given what the others all are.
   */
  readonly takenBy: readonly GuiAgentKind[];
}

const EVERY: readonly GuiAgentKind[] = [
  "claude",
  "codex",
  "opencode",
  "cursor",
  "acp",
];

const starts = (bytes: Uint8Array, text: string, at = 0): boolean =>
  [...text].every((char, i) => bytes[at + i] === char.charCodeAt(0));

/** An `<svg>`, after what may stand before one; never a web page with one in it. */
const SVG_START =
  /^\s*(?!<!doctype html|<html)<(?:svg[\s>/]|[?!][\s\S]*?<svg[\s>/])/i;

/** The brands of the ISO file at `bytes` (its `ftyp` box), one after another. */
function brands(bytes: Uint8Array): readonly string[] {
  if (!starts(bytes, "ftyp", 4)) return [];
  const end = Math.min((bytes[2]! << 8) | bytes[3]!, bytes.length);
  const found: string[] = [];
  for (let at = 8; at + 4 <= end; at += 4)
    found.push(String.fromCharCode(...bytes.subarray(at, at + 4)));
  return found;
}

export const PICTURE_KINDS: readonly PictureKind[] = [
  {
    name: "PNG",
    mediaType: "image/png",
    endings: [".png"],
    matches: (b) => starts(b, "\x89PNG\r\n"),
    takenBy: EVERY,
  },
  {
    name: "JPEG",
    mediaType: "image/jpeg",
    endings: [".jpg", ".jpeg"],
    matches: (b) => starts(b, "\xff\xd8\xff"),
    takenBy: EVERY,
  },
  {
    name: "GIF",
    mediaType: "image/gif",
    endings: [".gif"],
    matches: (b) => starts(b, "GIF8"),
    takenBy: ["claude", "opencode", "cursor"],
  },
  {
    name: "WebP",
    mediaType: "image/webp",
    endings: [".webp"],
    matches: (b) => starts(b, "RIFF") && starts(b, "WEBP", 8),
    takenBy: EVERY,
  },
  {
    name: "AVIF",
    mediaType: "image/avif",
    endings: [".avif"],
    matches: (b) => brands(b).some((one) => one === "avif" || one === "avis"),
    takenBy: [],
  },
  {
    name: "BMP",
    mediaType: "image/bmp",
    endings: [".bmp"],
    // Its four reserved bytes are zero.
    matches: (b) => starts(b, "BM") && starts(b, "\0\0\0\0", 6),
    takenBy: [],
  },
  {
    name: "SVG",
    mediaType: "image/svg+xml",
    endings: [".svg"],
    matches: (b) =>
      SVG_START.test(new TextDecoder().decode(b.subarray(0, 4096))),
    takenBy: [],
  },
];

/** The type a local file is drawn as, by the end of its name. */
export const PICTURE_TYPES: Readonly<Record<string, string>> =
  Object.fromEntries(
    PICTURE_KINDS.flatMap(({ endings, mediaType }) =>
      endings.map((end) => [end, mediaType] as const),
    ),
  );

/** What `bytes` are, when they are a picture DevHub knows. */
export function pictureKindOf(bytes: Uint8Array): PictureKind | undefined {
  return PICTURE_KINDS.find((kind) => kind.matches(bytes));
}

/** Whether something says it is a picture DevHub knows, before its bytes are read. */
export function isPictureType(mediaType: string): boolean {
  return PICTURE_KINDS.some((kind) => kind.mediaType === mediaType);
}

/** Whether it goes to an Agent as it is, whichever CLI the Agent is of. */
export function sentAsIs(kind: PictureKind): boolean {
  return EVERY.every((cli) => kind.takenBy.includes(cli));
}

/** The kinds a message to an Agent may hold: those some CLI reads. */
export const MESSAGE_PICTURES: readonly PictureKind[] = PICTURE_KINDS.filter(
  ({ takenBy }) => takenBy.length > 0,
);

/** `kinds`, as a sentence says them. */
export function pictureNames(kinds: readonly PictureKind[]): string {
  return kinds.map(({ name }) => name).join("、");
}

/** Why `file` is not taken as a picture, on whatever road it came. */
export function notAPicture(file: string): string {
  return `${file} は画像として扱えません。扱えるのは、中身が ${pictureNames(PICTURE_KINDS)} の画像です。`;
}

/**
 * `file`'s name, made safe for a folder of DevHub's and ending as what it
 * holds does: a copy is drawn as the type its name says.
 */
export function pictureFileName(file: string, kind: PictureKind): string {
  const safe = file
    .replace(/[^\p{L}\p{N}._-]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  const named = safe === "" || safe.startsWith(".") ? `image${safe}` : safe;
  return kind.endings.some((end) => named.toLowerCase().endsWith(end))
    ? named
    : `${named}${kind.endings[0]}`;
}
