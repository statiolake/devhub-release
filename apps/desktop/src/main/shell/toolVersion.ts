// `scripts/fetch-binaries.mjs`, which bundles the tools, loads this source as
// it is, so nothing of the app's is imported here but types
// (`scriptModules.test.ts`).
import { firstSaid } from "../../model/cutText.ts";
import type { OwnTool } from "./appRoot.js";
import layout from "./layout.json" with { type: "json" };

export function versionAnswer(
	tool: OwnTool,
	version: string,
): { readonly flag: string; readonly says: string } {
	const [flag, before] = layout.programs[tool].version as [string, string];
	return { flag, says: `${before}${version}` };
}

/**
 * Whether `said` is the answer of the version it `says`: no longer version is
 * (`10.6p21` is not `10.6p2`, `3.7c+devhub.1` not `3.7c`).
 */
export function answersVersion(said: string, says: string): boolean {
	const first = firstSaid(said);
	return first.startsWith(says) && !/^[\w.+-]/u.test(first.slice(says.length));
}
