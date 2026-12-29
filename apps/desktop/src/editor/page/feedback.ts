/**
 * Where an error a command said goes (`docs/editor.md` "Feedback"): the
 * Editor is a modern editor with Vim's keys, not Vim, so it says what VS
 * Code would say, where VS Code would say it. The engine still words its
 * errors as Vim does (`E486: …`, the core's tests read them); none of that
 * reaches the person as it is.
 *
 * 1. **Nothing** — not an error at all: the key just does nothing (`n` with
 *    no match, a mark that is not set, the end of the change list):
 *    the error is declared so (`model/vimErrors.ts`, `nothing`).
 * 2. **Where it happened** — a command line that failed opens again with
 *    what was typed and why under it, as a quick input's validation
 *    message (`line`); a key in a window that cannot do what it asks says
 *    so at the cursor, as VS Code's "No definition found" (`cursor`).
 * 3. **A notice** — a failure or a state the person must know, not tied to
 *    a widget (`notices.ts`): the file facts (`files.ts`), the servers'.
 * 4. **A question** — a close with unsaved changes asks over the buffer's
 *    text (`BufferFiles.askUnsaved`), its buttons the answers (保存して閉じる / 破棄して閉じる): the error names
 *    its buffer (`Message.unsaved`), and `lineOwner.ts` asks.
 *
 * The words shown are the error's own without Vim's code (`plainText`).
 */

import { isNothingDone, vimError } from "../../model/vimErrors";
import { isSearchLine, type CmdlineKind } from "../core/cmdline";

/** What ran: a command line typed after `:` `/` `?`, or keys (and what answers them later). */
export type RanFrom = CmdlineKind | "keys";

export type Feedback =
  | { readonly kind: "none" }
  | { readonly kind: "line"; readonly text: string }
  | { readonly kind: "cursor"; readonly text: string };

/** The words without Vim's code (`E486: `, `E: `). */
export function plainText(text: string): string {
  const first = text.split("\n")[0] ?? "";
  return first.replace(/^[EW]\d*:\s*/u, "").trim();
}

/** Where `text`, an error a command said, goes (classes 1 to 3 above). */
export function feedbackOf(text: string, origin: RanFrom): Feedback {
  const plain = plainText(text);
  if (text === vimError.interrupted) return { kind: "none" };
  if (origin === ":") return { kind: "line", text: plain };
  if (isNothingDone(text)) return { kind: "none" };
  if (isSearchLine(origin)) return { kind: "line", text: plain };
  return { kind: "cursor", text: plain };
}
