// What a bundled tool answers when it is asked for its version. The script
// that bundles them (`scripts/fetch-binaries.mjs`) loads this source as it is,
// so nothing of the app's is imported here but types
// (`scriptModules.test.ts`).
import { firstSaid } from "../../model/cutText.ts";
import type { OwnTool } from "./appRoot.js";
import layout from "./layout.json" with { type: "json" };

/** What asks a tool of this machine for its version, and what one of `version` answers with. */
export function versionAnswer(
	tool: OwnTool,
	version: string,
): { readonly flag: string; readonly says: string } {
	const [flag, before] = layout.programs[tool].version as [string, string];
	return { flag, says: `${before}${version}` };
}

/**
 * Whether `said`, a tool's answer, is that of the version it `says`: its first
 * line begins with it, and no longer version does (`10.6p21` is not `10.6p2`,
 * `3.7c+devhub.1` not `3.7c`).
 */
export function answersVersion(said: string, says: string): boolean {
	const first = firstSaid(said);
	return first.startsWith(says) && !/^[\w.+-]/u.test(first.slice(says.length));
}
