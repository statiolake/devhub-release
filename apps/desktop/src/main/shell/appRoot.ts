/**
 * The directory the running DevHub was built into: `apps/desktop` in a
 * checkout, `Contents/Resources/app` in a packaged app.
 *
 * This module is `out/main/shell/appRoot.js` in both — packaging copies
 * `out/` as it is — so three `..` from here is right in both. In the bundles
 * (`scripts/build-main-bundles.mjs`) every module's `import.meta.url` is still
 * its own file's in that tree, so this holds there too. Every path into the
 * build output hangs off this one value; where each program is beneath it is
 * `layout.json`, which the scripts that build, package and check the app read
 * too (`apps/desktop/scripts/targets.mjs`, `scripts/built_app.py`).
 */

import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { isRunnable } from "../runtime/runnable.js";
import layout from "./layout.json" with { type: "json" };

export const APP_ROOT = join(
	dirname(fileURLToPath(import.meta.url)),
	"..",
	"..",
	"..",
);

export const CLI_BUILDS = join(APP_ROOT, layout.cli);

/**
 * The `devhub` binary the app build left for one platform, `<os>-<arch>` as
 * DevHub names one (`darwin-arm64`, `linux-x64`, `linux-arm64`): the key of
 * every per-platform pin in `product.json` too. This machine's by default.
 */
export function cliBinaryPath(
	platform = `${process.platform}-${process.arch}`,
): string {
	return join(CLI_BUILDS, platform, layout.cliProgram);
}

/** The tools DevHub delivers to a host, and their manifest (`scripts/fetch-binaries.mjs`). */
export const HOST_TOOLS = join(APP_ROOT, layout.hostTools);

export function nativeHelperPath(helper: keyof typeof layout.helpers): string {
	return join(APP_ROOT, layout.native, layout.helpers[helper]);
}

/** What the build makes of DevHub's own sources, beside `out/main`: a directory, or a file. */
export type BuiltPart = keyof typeof layout.built;

export function builtPath(part: BuiltPart, ...inside: string[]): string {
	return join(APP_ROOT, layout.built[part], ...inside);
}

/**
 * One bundle for each page, named after it (`scripts/build-preloads.mjs` says
 * why); its bridges are in `ipc/contract.ts`.
 */
export function preloadPath(page: string): string {
	return builtPath("preloads", `${page}.js`);
}

/**
 * A tool the build bundles (`scripts/fetch-binaries.mjs`): each a row of
 * `layout.json`, with `here` when it is unpacked for this machine and `hosts`
 * when its tarballs are carried for the hosts. A row has only what is so.
 * `version`, of one this machine runs, is the flag that asks it and what its
 * answer has before the number.
 */
export type BuiltTool = keyof typeof layout.programs;

type ToolFor<Place extends string> = {
	[Tool in BuiltTool]: (typeof layout.programs)[Tool] extends Record<
		Place,
		boolean
	>
		? Tool
		: never;
}[BuiltTool];

export type HostBuiltTool = ToolFor<"hosts">;

export type OwnTool = ToolFor<"here">;

export function programInTool(tool: BuiltTool): string {
	return layout.programs[tool].path;
}

/** The program of a tool unpacked for this machine, whether or not this build has one. */
export function builtProgramPath(tool: OwnTool, appRoot = APP_ROOT): string {
	return join(appRoot, layout.tools, tool, programInTool(tool));
}

export function builtProgram(
	tool: OwnTool,
	appRoot = APP_ROOT,
): string | undefined {
	const path = builtProgramPath(tool, appRoot);
	return isRunnable(path) ? path : undefined;
}

export const SPEECH_PROGRAMS = layout.speech;

export function speechDirectories(appRoot: string): readonly string[] {
	const { packaged, checkout } = layout.speechIn;
	return [join(appRoot, packaged), join(appRoot, checkout)];
}

/** The PKCS#11 helper beside the ssh at `sshPath` in the same build of OpenSSH. */
export function sshPkcs11HelperPath(sshPath: string): string {
	const above = relative(join("/", programInTool("openssh")), "/");
	return join(sshPath, above, layout.sshPkcs11Helper);
}
