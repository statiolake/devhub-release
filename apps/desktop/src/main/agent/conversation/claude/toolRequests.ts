/**
 * A permission request about one of Claude's tools, as the model's
 * `RequestSubject`: a tool's name and input keys are known to this folder
 * alone (`tools.ts`), and past here nothing knows them.
 *
 * Deciding on a request takes two things: what the call is for, in a
 * sentence, and exactly what it will do. So a known tool's request has a
 * heading (the call's own `description` when it has one, else what the tool
 * does), the command, change or one value it acts on, and a note for anything
 * else that changes what allowing it means. A tool this does not know, or an
 * input with a key it does not know, goes as its raw input: nothing the call
 * carries is ever left off the card unread.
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

/** What a request to run `tool` with `input` asks, for `reason` when the CLI gives one. */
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
