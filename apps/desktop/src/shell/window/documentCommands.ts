/**
 * DevHub's commands for the bindings of the engines the window's document owns
 * itself (`ShellBridge.runBoundCommand`).
 */

import type { BoundCommands } from "../../editor/core/services";
import { shellBridge } from "./bridge";
import { worded } from "../failure";

export const documentCommands: BoundCommands = {
  run: (command, args) => ({
    server: "DevHub",
    what: command,
    settled: worded(shellBridge().runBoundCommand(command, args)),
    cancel: () => undefined,
  }),
};
