/**
 * A press's command (`docs/keybindings.md` "The command line"): the line
 * its key and the command line run, run from a page's button. What main
 * says back is not dropped: a refusal and a failure are said as the page's
 * failure, on the desktop and on the phone alike (whose bridge runs only
 * the commands the phone may: `model/phoneCommands.ts`), and from DevHub's
 * other windows (Settings), which have the same two members and nothing
 * else of the window's bridge (`COMMAND_RUN_CALLS`, `PAGE_CALLS`).
 */

import type { Bridge } from "../../ipc/calls";
import type { COMMAND_RUN_CALLS } from "../../ipc/commandLine";
import type { PAGE_CALLS } from "../../ipc/page";
import { pageBridge } from "../bridge";
import { toAppError } from "../failure";
import { Refusal } from "../../model/refusal";

/** The two members a press needs, on whichever page it is pressed. */
function bridge(): Bridge<typeof COMMAND_RUN_CALLS> &
  Bridge<typeof PAGE_CALLS> {
  return pageBridge("pressing");
}

/** Run `line`; settles once it ran, or rejects with why it did not. */
export async function commandLineRun(line: string): Promise<void> {
  const answer = await bridge().runCommandLine(line);
  if (answer?.kind === "refused") throw new Refusal(answer.reason);
}

/** Run `line` from a press: why it did not run is said. */
export function runCommandLine(line: string): void {
  commandLineRun(line).catch((error: unknown) => {
    bridge().raiseFailure(toAppError(error));
  });
}
