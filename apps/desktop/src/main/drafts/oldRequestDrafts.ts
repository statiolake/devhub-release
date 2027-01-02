/**
 * What was written for a request, as `unsent.json` had it before each field of
 * the request was a draft of its own: one record for all its questions, or for
 * its reason, whose words were JSON. A field told of twice had two such texts,
 * a blank line between them (`draftOf`), which JSON never has in it.
 */

import { requestId } from "../../model/conversation.js";
import { type AgentId, readId } from "../../model/ids.js";
import { asRecord } from "../../model/record.js";
import { draftKey, draftOf } from "../../model/draft.js";

/** Itself, unless it is one of those. */
export function eachFieldsOwn(
	key: string,
	record: unknown,
): readonly (readonly [key: string, record: unknown])[] {
	const of = parsed(key);
	const agentId = readId<AgentId>(of?.["agentId"]);
	if (
		of?.["kind"] !== "request" ||
		agentId === undefined ||
		typeof of["request"] !== "string" ||
		typeof record !== "string"
	)
		return [[key, record]];
	const its = { agentId, request: requestId(of["request"]) };
	const words = new Map<string, string>();
	const add = (field: string, text: unknown) => {
		if (typeof text === "string")
			words.set(field, draftOf([words.get(field) ?? "", text]));
	};
	const reason = draftKey({ kind: "reason", ...its });
	for (const piece of record.split("\n\n")) {
		const fields = parsed(piece);
		// Not a form's: the person's words all the same.
		if (fields === undefined) add(reason, piece);
		else if (of["part"] === "choice") add(reason, fields["text"]);
		else
			for (const [question, text] of Object.entries(fields))
				add(draftKey({ kind: "answer", ...its, question }), text);
	}
	return [...words].filter(([, text]) => text !== "");
}

/**
 * `key`, or the composer's of the same conversation where it is of the field a
 * question on the side had of its own: the words are the person's still.
 */
export function composersKey(key: string): string {
	const of = parsed(key);
	const part = of?.["part"];
	if (of?.["kind"] === "aside") return JSON.stringify({ ...of, kind: "agent" });
	if (
		of?.["kind"] === "closed" &&
		typeof part === "string" &&
		parsed(part)?.["kind"] === "aside"
	)
		return JSON.stringify({ ...of, part: JSON.stringify({ kind: "agent" }) });
	return key;
}

function parsed(text: string): Readonly<Record<string, unknown>> | undefined {
	try {
		return asRecord(JSON.parse(text));
	} catch (error: unknown) {
		if (error instanceof SyntaxError) return undefined;
		throw error;
	}
}
