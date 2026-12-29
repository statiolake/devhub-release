/** Text files as a fake machine reads and saves them (`wholeText.ts`). */

import { Buffer } from "node:buffer";
import { RuntimeFileError, type Runtime } from "./runtime.js";
import { versionOf } from "./wholeFile.js";

/**
 * `Runtime.readFile` of files whose text is `text`'s to say; `undefined` or
 * an `ENOENT` of it: nothing is there.
 */
export function readsTexts(
	text: (path: string) => string | undefined | Promise<string | undefined>,
): Runtime["readFile"] {
	return async (path, { atMost }) => {
		let found: string | undefined;
		try {
			found = await text(path);
		} catch (failure: unknown) {
			if (!(failure instanceof RuntimeFileError && failure.code === "ENOENT"))
				throw failure;
		}
		if (found === undefined) return { kind: "absent" };
		const bytes = Buffer.from(found, "utf8");
		return bytes.length > atMost
			? { kind: "large", bytes: bytes.length }
			: { kind: "bytes", bytes };
	};
}

/** `Runtime.saveFile` that hands each text to `save`. */
export function savesTexts(
	save: (path: string, text: string) => unknown,
): Runtime["saveFile"] {
	return async (path, bytes) => {
		await save(path, Buffer.from(bytes).toString("utf8"));
		return { kind: "written", version: versionOf(bytes), created: true };
	};
}
