import { APP_ROOT, builtProgram, builtProgramPath } from "../shell/appRoot.js";
import type { Reason } from "../../model/refusal.js";
import { appLacksBuilt } from "./appPrograms.js";

export function bundledRgPath(appRoot = APP_ROOT): string {
	return builtProgramPath("rg", appRoot);
}

export function bundledRg(appRoot = APP_ROOT): string | undefined {
	return builtProgram("rg", appRoot);
}

export function bundledRgMissing(appRoot = APP_ROOT): Reason {
	return appLacksBuilt(
		"rg",
		bundledRgPath(appRoot),
		", and the Editor's search runs DevHub's own ripgrep, never one from the PATH",
	);
}
