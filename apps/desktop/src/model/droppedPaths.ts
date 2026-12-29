/**
 * What a drop of files puts in a page's input (`docs/page-drops.md`): the
 * paths as text, written for the input they go into.
 *
 * - **A terminal** (`shell`): each path one POSIX shell word, by the app's
 *   one quoting rule (`shellQuote.ts`), left bare when it has
 *   nothing a shell reads; a space after the last, as a terminal does, so
 *   the next word is typed after it.
 * - **A text field** (`plain`): the paths as they are, a space between.
 */

import type { KeyInput } from "./vimKeys.js";
import { readableCommand } from "./shellQuote.js";
import { DEVHUB_FOLDER } from "./devhubFolder.js";
import type { KeyPlatform, Platform } from "./keyNotation.js";

/** How an input takes paths: a shell's words, or a field's text. */
export type DropQuoting = "shell" | "plain";

/** `paths` as the text `quoting` wants. */
export function droppedText(
  paths: readonly string[],
  quoting: DropQuoting,
): string {
  if (quoting === "plain") return paths.join(" ");
  return `${readableCommand(paths)} `;
}

/**
 * Where an Agent's 「ワークツリーにコピーして挿入」 copies a file from the OS,
 * relative to its Workspace's folder: beside the Workspace's own DevHub
 * files (`model/devhubFolder.ts`: kept out of git).
 */
export const DROPPED_FILES = `${DEVHUB_FOLDER}/dropped`;

/** Why what is asked for this machine's sake is refused in a Workspace on another (`host`). */
export function workspaceElsewhere(host: string, refused: string): string {
  return `このワークスペースは ${host} にあるため、${refused}`;
}

/**
 * Why this Mac's files cannot be copied into a Workspace on another
 * machine (`host`), or opened there: there is no road for a file's bytes
 * to that machine.
 */
export function droppedElsewhere(
  host: string,
  act: "コピーできません" | "開けません" = "コピーできません",
): string {
  return workspaceElsewhere(host, `このマシンのファイルは${act}`);
}

/** The keys held in a drag that a copy goes by, one for each system. */
export type CopyKeys = Pick<KeyInput, "altKey" | "ctrlKey">;

/**
 * The modifier the platform's file manager copies with: Option on the Mac
 * (Finder), Control on Windows and Linux (Explorer, the Linux file managers).
 */
const COPY_KEY = {
  mac: { held: "altKey", name: "Option" },
  other: { held: "ctrlKey", name: "Ctrl" },
} as const satisfies Record<
  KeyPlatform,
  { readonly held: keyof CopyKeys; readonly name: string }
>;

/** Whether a drag is a copy rather than a move: the copy modifier is held. */
export function copiesOnDrop(platform: Platform, keys: CopyKeys): boolean {
  return keys[COPY_KEY[platform === "mac" ? "mac" : "other"].held];
}

/** The copy modifier's name on `platform`, as a hint says it. */
export function copyKeyName(platform: Platform): string {
  return COPY_KEY[platform === "mac" ? "mac" : "other"].name;
}
