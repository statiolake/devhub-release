/**
 * The bash inside DevHub, unpacked into `out/bash` by
 * `scripts/fetch-binaries.mjs` at build time — `apps/desktop/out/bash` in a
 * checkout, `Contents/Resources/app/out/bash` in the packaged app, where
 * packaging signs it (`scripts/package-nightly.py`).
 *
 * Every bash DevHub runs on this machine is this one, never one found on the
 * PATH (`docs/bundled-binaries.md`): today that is the shell Claude Code is
 * given (`CLAUDE_CODE_SHELL`, `LocalRuntime.claudeShell`). On an SSH host the
 * same bash is delivered (`toolDelivery.ts`).
 */

import { APP_ROOT, builtProgram, builtProgramPath } from "../shell/appRoot.js";
import type { Reason } from "../../model/refusal.js";
import { appLacksBuilt } from "./appPrograms.js";

/** Where it is, whether or not this build has one. */
export function bundledBashPath(appRoot = APP_ROOT): string {
	return builtProgramPath("bash", appRoot);
}

/** The bundled `bash` when it is there and executable; `undefined` when not. */
export function bundledBash(appRoot = APP_ROOT): string | undefined {
	return builtProgram("bash", appRoot);
}

/** What a build without one is told. */
export function bundledBashMissing(appRoot = APP_ROOT): Reason {
	return appLacksBuilt(
		"bash",
		bundledBashPath(appRoot),
		", and Claude Code is given DevHub's own bash, never one from the PATH",
	);
}
