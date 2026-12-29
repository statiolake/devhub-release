/** A folder for a store of its own. */

import { textOrJson } from "../../model/jsonValue.js";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "../../model/temp.testKit.js";

export function folder(files: Record<string, unknown> = {}): string {
	const dir = makeTempDir("tasks-");
	for (const [name, value] of Object.entries(files))
		writeFileSync(join(dir, name), textOrJson(value));
	return dir;
}
