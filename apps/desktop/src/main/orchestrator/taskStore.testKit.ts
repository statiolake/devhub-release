/** A folder for a store of its own. */

import { textOrJson } from "../../model/jsonValue.js";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { TaskStore } from "./taskStore.js";
import {
	tasksFromJson,
	tasksJson,
} from "../../model/tasksStorage/current/file.js";
import { makeTempDir } from "../../model/temp.testKit.js";

export function folder(files: Record<string, unknown> = {}): string {
	const dir = makeTempDir("tasks-");
	for (const [name, value] of Object.entries(files))
		writeFileSync(join(dir, name), textOrJson(value));
	return dir;
}

/** `store` as a restart of DevHub reads it back from its file. */
export const reloaded = (store: TaskStore): TaskStore =>
	TaskStore.inMemory(
		tasksFromJson(JSON.parse(JSON.stringify(tasksJson(store.file)))),
	);
