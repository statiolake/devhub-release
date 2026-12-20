/**
 * A press's command (`docs/keybindings.md` "The command line"): the line
 * its key and the command line run, run from a page's button. What main
 * says back is not dropped: a refusal and a failure are said as the page's
 * failure, on the desktop and on the phone alike (whose bridge runs only
 * the commands the phone may: `main/web/webCalls.ts`), and from DevHub's
 * other windows (Settings), which have the same two members and nothing
 * else of the window's bridge (`CommandRunBridge`, `PageBridge`).
 */

import type { CommandRunBridge, PageBridge } from "../../ipc/contract";
import { pageBridge } from "../bridge";
import { toAppError } from "../failure";

/** The two members a press needs, on whichever page it is pressed. */
function bridge(): CommandRunBridge & PageBridge {
  return pageBridge<CommandRunBridge & PageBridge>("pressing");
}

/** Run `line`; settles once it ran, or rejects with why it did not. */
export async function commandLineRun(line: string): Promise<void> {
  const answer = await bridge().runCommandLine(line);
  if (answer?.kind === "refused") throw new Error(answer.why);
}

/** Run `line` from a press: why it did not run is said. */
export function runCommandLine(line: string): void {
  commandLineRun(line).catch((error: unknown) => {
    bridge().raiseFailure(toAppError(error));
  });
}
