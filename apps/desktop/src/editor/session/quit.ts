/** `:qa`: `docs/editor.md` "Buffers, windows, tab pages". */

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
