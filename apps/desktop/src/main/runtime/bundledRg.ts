/**
 * The ripgrep inside DevHub, unpacked into `out/rg` by
 * `scripts/fetch-binaries.mjs` at build time — `apps/desktop/out/rg` in a
 * checkout, `Contents/Resources/app/out/rg` in the packaged app, where
 * packaging signs it (`scripts/package-nightly.py`). ripgrep's archive puts
 * the binary at its top: `out/rg/rg`.
 *
 * Every ripgrep DevHub runs on this machine is this one, never one found on
 * the PATH (`docs/bundled-binaries.md`): today that is the Editor's search
 * (`editorHost/search.ts`, `Runtime.rgProgram`). On an SSH host the same
 * release is delivered (`toolDelivery.ts`).
 */

import { APP_ROOT, builtProgram, builtProgramPath } from "../shell/appRoot.js";
import type { Reason } from "../../model/refusal.js";
import { appLacks } from "./appPrograms.js";

/** Where it is, whether or not this build has one. */
export function bundledRgPath(appRoot = APP_ROOT): string {
	return builtProgramPath("rg", appRoot);
}

/** The bundled `rg` when it is there and executable; `undefined` when not. */
export function bundledRg(appRoot = APP_ROOT): string | undefined {
	return builtProgram("rg", appRoot);
}

/** What a build without one is told. */
export function bundledRgMissing(appRoot = APP_ROOT): Reason {
	return appLacks(
		"rg",
		`This build of DevHub has no rg (${bundledRgPath(appRoot)} is missing), ` +
			"and the Editor's search runs DevHub's own ripgrep, never one from the PATH. " +
			"A packaged DevHub carries one; in a checkout, `pnpm --filter @devhub/desktop build:binaries` fetches it.",
	);
}
