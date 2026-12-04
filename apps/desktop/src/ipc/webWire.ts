/**
 * Bytes on the phone's wire (`docs/web-ui.md`, "How the page reaches
 * DevHub"): the calls are JSON, and JSON has no bytes. A `Uint8Array` (a
 * picture an answer embeds, a slide a deck saves) travels as
 * `{ "$bytes": "<base64>" }` both ways, and is a `Uint8Array` again on the
 * other side — the shape the window's IPC hands its pages.
 */

const TAG = "$bytes";

function toBase64(bytes: Uint8Array): string {
	let binary = "";
	const step = 0x8000;
	for (let at = 0; at < bytes.length; at += step)
		binary += String.fromCharCode(...bytes.subarray(at, at + step));
	return btoa(binary);
}

function fromBase64(text: string): Uint8Array {
	const binary = atob(text);
	const bytes = new Uint8Array(binary.length);
	for (let at = 0; at < binary.length; at += 1)
		bytes[at] = binary.charCodeAt(at);
	return bytes;
}

/** `value` as the wire's JSON, its bytes as base64. */
export function wireStringify(value: unknown): string {
	return JSON.stringify(value, function (this: unknown, key: string, each) {
		// A Node `Buffer` has made itself `{ type, data }` by now (`toJSON`):
		// the holder still has the bytes.
		const original = (this as Record<string, unknown>)[key];
		return original instanceof Uint8Array
			? { [TAG]: toBase64(original) }
			: (each as unknown);
	});
}

/** The wire's JSON read back, its bytes `Uint8Array`s again. */
export function wireParse(text: string): unknown {
	return JSON.parse(text, (_key, each: unknown) => {
		if (
			typeof each === "object" &&
			each !== null &&
			Object.keys(each).length === 1 &&
			typeof (each as Record<string, unknown>)[TAG] === "string"
		)
			return fromBase64((each as Record<string, string>)[TAG] as string);
		return each;
	});
}
