/**
 * What waited for the writes under way (`WaitingCommand`), given again on the
 * session as it is then: `docs/editor.md` "Buffers, windows, tab pages".
 */

import type { CommandAgain } from "../core/engineCore";
import type { BufferId } from "../core/types";
import { deleteBuffers, reloadOwnFile } from "./buffers";
import {
  isLoaded,
  windowOf,
  windowShowing,
  type Session,
  type SessionStep,
  type WaitingCommand,
} from "./model";
import type { PageId } from "../../model/ids";
import { quitAll } from "./quit";
import { closeWindow } from "./windows";

/** Undefined: every buffer's. */
export function waitsOn(
  session: Session,
  then: WaitingCommand,
): BufferId | undefined {
  switch (then.kind) {
    case "closeWindow":
      return windowOf(session, then.window).buffer;
    case "closeAll":
      return undefined;
    case "delete":
    case "reload":
      return then.buffer;
  }
}

/** For the question of what a step's command would lose. */
export interface StepAgain {
  readonly again: CommandAgain;
  readonly window: PageId | undefined;
}

const typed = (name: string, rest = ""): CommandAgain => ({
  line: `${name}${rest}`,
  forced: `${name}!${rest}`,
});

/** Undefined when what it was about has gone meanwhile. */
export function goOn(
  session: Session,
  then: WaitingCommand,
): (StepAgain & { readonly step: SessionStep }) | undefined {
  const { force } = then;
  switch (then.kind) {
    case "closeWindow": {
      const { window } = then;
      if (!session.windows.has(window)) return undefined;
      return {
        step: closeWindow(session, { window, force }),
        again: typed("q"),
        window,
      };
    }
    case "closeAll":
      return {
        step: quitAll(session, { force }),
        again: typed("qa"),
        window: session.current,
      };
    case "delete": {
      const { buffer, wipe } = then;
      if (!session.buffers.has(buffer)) return undefined;
      return {
        step: deleteBuffers(session, { buffers: [buffer], wipe, force }),
        again: typed(wipe ? "bw" : "bd", ` ${String(buffer)}`),
        window: session.current,
      };
    }
    case "reload": {
      const { buffer, encoding } = then;
      if (!isLoaded(session, buffer)) return undefined;
      return {
        step: reloadOwnFile(session, {
          buffer,
          force,
          ...(encoding === undefined ? {} : { encoding }),
        }),
        again:
          encoding === undefined ? typed("e") : typed("reopen", ` ${encoding}`),
        window: windowShowing(session, buffer),
      };
    }
  }
}
