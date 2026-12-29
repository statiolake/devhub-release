/**
 * What waited for the writes under way (`WaitingCommand`, the effect
 * `afterWrites`), given again once they have landed (`docs/editor.md`
 * "Buffers, windows, tab pages"): the same command on the session as it is
 * then, so what was typed meanwhile is asked about as at any other.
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
  type WindowId,
} from "./model";
import { quitAll } from "./quit";
import { closeWindow } from "./windows";

/** The buffer whose writes `then` waits for; undefined: every buffer's. */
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

/** How a step's command is given again, and where it was given: for the question of what it would lose. */
export interface StepAgain {
  readonly again: CommandAgain;
  readonly window: WindowId | undefined;
}

/** A command as it is typed: its name, the `!` that forces it, and what follows. */
const typed = (name: string, rest = ""): CommandAgain => ({
  line: `${name}${rest}`,
  forced: `${name}!${rest}`,
});

/**
 * `then` given now: its step, how it is typed (for the unsaved-changes
 * question), and the window it is about; undefined when what it was about has
 * gone meanwhile.
 */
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
