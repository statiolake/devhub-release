/**
 * Every tmux DevHub runs on this machine is this one (`docs/terminal-mode.md`,
 * "DevHub's tmux").
 */

import { APP_ROOT, builtProgram, builtProgramPath } from "../shell/appRoot.js";
import type { Reason } from "../../model/refusal.js";
import { appLacksBuilt } from "../runtime/appPrograms.js";

export function bundledTmuxPath(appRoot = APP_ROOT): string {
	return builtProgramPath("tmux", appRoot);
}

export function bundledTmux(appRoot = APP_ROOT): string | undefined {
	return builtProgram("tmux", appRoot);
}

export function bundledTmuxMissing(appRoot = APP_ROOT): Reason {
	return appLacksBuilt("tmux", bundledTmuxPath(appRoot));
}
