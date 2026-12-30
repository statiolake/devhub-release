/**
 * A permission request about one of Claude's tools, as the model's
 * `RequestSubject`.
 *
 * A tool this does not know, or an input with a key it does not know, goes as
 * its raw input.
 */

import type { JsonObject } from "../../../../model/jsonValue.js";
import {
	type RequestNote,
	type RequestSubject,
	type CallTarget,
	callTitleText,
	type RequestWords,
} from "../../../../model/conversation.js";
import { callTarget } from "../toolTitle.js";
import { claudeToolTitle, SHAPES } from "./tools.js";
import { toolInputDiff } from "./toolInputDiff.js";

export function toolRequestSubject(
	tool: string,
	input: JsonObject,
	reason: string | undefined,
): RequestSubject {
	const known = read(tool, input);
	const asked = {
		reason,
		...(known === undefined
			? {}
			: { heading: known.heading, notes: known.notes }),
	};
	if (known !== undefined) {
		if (known.target.as === "command")
			return {
				kind: "command",
				command: known.target.text,
				cwd: undefined,
				...asked,
			};
		const change = toolInputDiff(tool, input);
		if (change !== undefined)
			return { kind: "file-change", files: [change], ...asked };
	}
	return {
		kind: "tool",
		tool,
		title: callTitleText(claudeToolTitle(tool, input)),
		input,
		...(known === undefined ? {} : { target: known.target }),
		...asked,
	};
}

/**
 * The request as its tool's shape reads it, or undefined when it is not one
 * this knows: an unknown tool, the target missing or not text, or a key the
 * tool is not known to take.
 */
function read(
	tool: string,
	input: JsonObject,
):
	| (Required<Pick<RequestWords, "heading" | "notes">> & {
			readonly target: CallTarget;
	  })
	| undefined {
	const shape = Object.hasOwn(SHAPES, tool) ? SHAPES[tool] : undefined;
	if (shape === undefined) return undefined;
	const target = input[shape.target];
	if (typeof target !== "string" || target.trim() === "") return undefined;
	const allowed = new Set([shape.target, ...shape.keys]);
	if (Object.keys(input).some((key) => !allowed.has(key))) return undefined;
	return {
		heading: shape.heading(input),
		target: { text: target, as: shape.as ?? "text" },
		notes: (shape.notes?.(input) ?? []).filter(
			(note): note is RequestNote => note !== false,
		),
	};
}

/** What a call of `tool` with `input` acts on: a plan is the document it puts before the person. */
export function toolTarget(
	tool: string,
	input: JsonObject,
): CallTarget | undefined {
	const known = read(tool, input);
	if (known?.target.as === "document") return known.target;
	const target = callTarget(input);
	return target?.as === "command" && input.run_in_background === true
		? { ...target, background: true }
		: target;
}
