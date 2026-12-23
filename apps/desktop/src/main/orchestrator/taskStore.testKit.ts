/** A folder for a store of its own. */

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTempDir } from "../../model/temp.testKit.js";

export function folder(files: Record<string, unknown> = {}): string {
	const dir = makeTempDir("tasks-");
	for (const [name, value] of Object.entries(files))
		writeFileSync(
			join(dir, name),
			typeof value === "string" ? value : JSON.stringify(value),
		);
	return dir;
}
