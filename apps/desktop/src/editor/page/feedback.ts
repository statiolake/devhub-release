/**
 * Where an error a command said goes (`docs/editor.md` "Feedback"): nothing or
 * where it happened. Which errors are nothing is declared with them
 * (`model/vimErrors.ts`, `nothing`).
 *
 * The words shown are the error's first line that says something: a server's or
 * a shell's error can be of more than a line has room for.
 */

import { firstSaid } from "../../model/cutText";
import { isNothingDone, type EditorError } from "../../model/vimErrors";
import { isSearchLine, type CmdlineKind } from "../core/cmdline";

/** What ran: a command line typed after `:` `/` `?`, or keys (and what answers them later). */
export type RanFrom = CmdlineKind | "keys";

export type Feedback =
  | { readonly kind: "none" }
  | { readonly kind: "line"; readonly text: string }
  | { readonly kind: "cursor"; readonly text: string };

export function feedbackOf(
  { code, words }: EditorError,
  origin: RanFrom,
): Feedback {
  const plain = firstSaid(words);
  if (code === "interrupted") return { kind: "none" };
  if (origin === ":") return { kind: "line", text: plain };
  if (isNothingDone(code)) return { kind: "none" };
  if (isSearchLine(origin)) return { kind: "line", text: plain };
  return { kind: "cursor", text: plain };
}

export const isUnsaid = (error: EditorError): boolean =>
  feedbackOf(error, "keys").kind === "none";
