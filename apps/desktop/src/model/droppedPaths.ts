/** What a drop of files puts in a page's input (`docs/page-drops.md`). */

import type { KeyInput } from "./vimKeys.js";
import { readableCommand } from "./shellQuote.js";
import { DEVHUB_FOLDER } from "./devhubFolder.js";
import type { KeyPlatform, Platform } from "./keyNotation.js";

export type DropQuoting = "shell" | "plain";

/**
 * For a shell, a space after the last, as a terminal does, so the next word is
 * typed after it.
 */
export function droppedText(
  paths: readonly string[],
  quoting: DropQuoting,
): string {
  if (quoting === "plain") return paths.join(" ");
  return `${readableCommand(paths)} `;
}

/**
 * Where an Agent's 「ワークツリーにコピーして挿入」 copies a file from the OS,
 * relative to its Workspace's folder.
 */
export const DROPPED_FILES = `${DEVHUB_FOLDER}/dropped`;

export function workspaceElsewhere(host: string, refused: string): string {
  return `このワークスペースは ${host} にあるため、${refused}`;
}

/** There is no road for a file's bytes to another machine. */
export function droppedElsewhere(
  host: string,
  act: "コピーできません" | "開けません" = "コピーできません",
): string {
  return workspaceElsewhere(host, `このマシンのファイルは${act}`);
}

type CopyKeys = Pick<KeyInput, "altKey" | "ctrlKey">;

/**
 * As the platform's file manager copies: the Finder; Explorer and the Linux
 * file managers.
 */
const COPY_KEY = {
  mac: "altKey",
  other: "ctrlKey",
} as const satisfies Record<KeyPlatform, keyof CopyKeys>;

const copyKeyOf = (platform: Platform) =>
  COPY_KEY[platform === "mac" ? "mac" : "other"];

export function copiesOnDrop(platform: Platform, keys: CopyKeys): boolean {
  return keys[copyKeyOf(platform)];
}
