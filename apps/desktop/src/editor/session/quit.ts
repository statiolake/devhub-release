/**
 * `:qa` (`docs/editor.md` "Buffers, windows, tab pages"): every window of the
 * Editor closed, all or none, through the one close rule — the same close
 * of a set `:tabclose` sends, of every place of the Editor's
 * kind (`pane close --scope kind`). `:q` and its rules are `closeWindow`
 * (`windows.ts`). The buffers stay, as a window's close leaves them; a
 * modified one no window would show any more refuses it first (`closing`).
 */

import {
  afterWrites,
  currentWindowId,
  failedUnsaved,
  ok,
  pane,
  paneOf,
  type Session,
  type SessionStep,
} from "./model";
import { closing } from "./windows";

/** `:qa` (`force`: `:qa!`), once no write is in flight (`:wqa`, `afterWrites`). */
export function quitAll(
  session: Session,
  args: { readonly force?: boolean } = {},
): SessionStep {
  const force = args.force === true;
  if ([...session.buffers.values()].some((e) => e.writing === true))
    return afterWrites(session, { kind: "closeAll", force });
  const refused = force
    ? undefined
    : closing(session, [...session.windows.keys()]);
  if (refused !== undefined) return failedUnsaved(session, refused, "close");
  return ok(session, [
    pane(
      "close",
      paneOf(currentWindowId(session)),
      "--scope",
      "kind",
      "--top",
      ...(force ? ["--force"] : []),
    ),
  ]);
}
