/**
 * What a drop of files puts in a page's input (`docs/page-drops.md`): the
 * paths as text, written for the input they go into.
 *
 * - **A terminal** (`shell`): each path one POSIX shell word, by the app's
 *   one quoting rule (`main/runtime/quote.ts`), left bare when it has
 *   nothing a shell reads; a space after the last, as a terminal does, so
 *   the next word is typed after it.
 * - **A text field** (`plain`): the paths as they are, a space between.
 */

import { shellQuote } from "../main/runtime/quote.js";
import { DEVHUB_FOLDER } from "./devhubFolder.js";
import type { Platform } from "./keyNotation.js";

/** How an input takes paths: a shell's words, or a field's text. */
export type DropQuoting = "shell" | "plain";

/** What a shell reads as itself: a path of only these needs no quotes. */
const BARE = /^[A-Za-z0-9_@%+=:,./-]+$/u;

/** `paths` as the text `quoting` wants. */
export function droppedText(
  paths: readonly string[],
  quoting: DropQuoting,
): string {
  if (quoting === "plain") return paths.join(" ");
  return `${paths
    .map((path) => (BARE.test(path) ? path : shellQuote(path)))
    .join(" ")} `;
}

/**
 * Where an Agent's 「ワークツリーにコピーして挿入」 copies a file from the OS,
 * relative to its Workspace's folder: beside the Workspace's own DevHub
 * files (`model/devhubFolder.ts`: kept out of git).
 */
export const DROPPED_FILES = `${DEVHUB_FOLDER}/dropped`;

/**
 * Why this Mac's files cannot be copied into a Workspace on another
 * machine (`host`): there is no road for a file's bytes to that machine.
 */
export function droppedElsewhere(host: string): string {
  return `このワークスペースは ${host} にあるため、この Mac のファイルはコピーできません`;
}

/**
 * Whether a drag is a copy rather than a move, by the modifier the
 * platform's file manager copies with: Option on the Mac (Finder), Control
 * on Windows and Linux (Explorer, the Linux file managers).
 */
export function copiesOnDrop(
  platform: Platform,
  keys: { readonly altKey: boolean; readonly ctrlKey: boolean },
): boolean {
  return platform === "mac" ? keys.altKey : keys.ctrlKey;
}
