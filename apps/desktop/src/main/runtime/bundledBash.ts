import { APP_ROOT, builtProgram, builtProgramPath } from "../shell/appRoot.js";
import type { Reason } from "../../model/refusal.js";
import { appLacksBuilt } from "./appPrograms.js";

export function bundledBashPath(appRoot = APP_ROOT): string {
	return builtProgramPath("bash", appRoot);
}

export function bundledBash(appRoot = APP_ROOT): string | undefined {
	return builtProgram("bash", appRoot);
}

export function bundledBashMissing(appRoot = APP_ROOT): Reason {
	return appLacksBuilt(
		"bash",
		bundledBashPath(appRoot),
		", and Claude Code is given DevHub's own bash, never one from the PATH",
	);
}
