import { accessSync, constants, statSync } from "node:fs";

/** Whether `path` is a file this process may run. */
export function isRunnable(path: string): boolean {
	try {
		accessSync(path, constants.X_OK);
		return statSync(path).isFile();
	} catch {
		return false;
	}
}
