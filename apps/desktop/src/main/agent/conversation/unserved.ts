/**
 * What a CLI is told when it asks DevHub for something DevHub does not do: it
 * is always answered, so that it does not wait. What the person is told is
 * `TranscriptWriter.unserved`.
 */
export const unservedWords = (method: string): string =>
	`DevHub does not serve ${method}`;

/** The same as JSON-RPC's error ("method not found"), for Codex and ACP. */
export const unservedError = (method: string) => ({
	code: -32601,
	message: unservedWords(method),
});
