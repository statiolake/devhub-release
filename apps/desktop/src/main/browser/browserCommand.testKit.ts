/** What `devhub --tell browser …` asks of the browser, read as the app reads it. */

import { tellFromWords } from "../cli/tell/request.js";
import { toBrowser, type BrowserCommand } from "./verbs.js";

/** `words` as typed after `browser` in `/w`, `stdin` piped in; what is refused, thrown. */
export function browserCommand(
	words: readonly string[],
	stdin?: string,
	/** The files the command read, by path: their text. */
	files: Readonly<Record<string, string>> = {},
): BrowserCommand {
	const read = tellFromWords(
		["browser", ...words],
		"/w",
		"/home/user",
		stdin,
		Object.fromEntries(
			Object.entries(files).map(([path, text]) => [
				path,
				Buffer.from(text).toString("base64"),
			]),
		),
	);
	if (read.kind !== "tell")
		throw new Error(read.kind === "invalid" ? read.message : read.kind);
	return toBrowser(read.command as Parameters<typeof toBrowser>[0]);
}
