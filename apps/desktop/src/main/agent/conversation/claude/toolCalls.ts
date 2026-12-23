/**
 * What a Claude Code tool call says of itself: what its input asks for (a
 * plan, a change, a subagent) and what its result gave back.
 */

import type { JsonObject } from "../../../../model/jsonValue.js";
import type { AnsweredQuestions, ToolUseResult, UserBlock } from "./decode.js";
import { SUBAGENT_TOOLS, todoPlan } from "./tools.js";
import { FILE_TOOLS, toolInputDiff } from "./toolInputDiff.js";
import {
	answerTo,
	entryId,
	type AskedQuestion,
	type EntryId,
	type FileDiff,
	type PlanStep,
	type Question,
	type SubagentInfo,
	type ToolEntry,
	type ToolOutput,
	type ToolOutputPart,
} from "../../../../model/conversation.js";

export function toolEntryId(toolUseId: string): EntryId {
	return entryId(`tool:${toolUseId}`);
}

/** The `tool_use` id a call's entry is named by (`toolEntryId`). */
export function toolUseIdOf(call: EntryId): string {
	if (!call.startsWith("tool:")) {
		throw new Error(`${call} is not a call's entry`);
	}
	return call.slice("tool:".length);
}

/** The plan a call sets: TodoWrite's. */
export function plannedSteps(
	name: string,
	input: JsonObject,
): readonly PlanStep[] | undefined {
	return name === "TodoWrite" ? todoPlan(input) : undefined;
}

export function spawnsOf(
	name: string,
	input: JsonObject,
	before: SubagentInfo | undefined,
): SubagentInfo | undefined {
	if (!SUBAGENT_TOOLS.has(name)) return undefined;
	const text = (key: string) =>
		typeof input[key] === "string" ? (input[key] as string) : undefined;
	return {
		label: text("subagent_type") ?? text("description") ?? name,
		prompt: text("prompt") ?? "",
		model: text("model"),
		state: before?.state ?? "running",
		takesMessages: false,
	};
}

/**
 * The change a file tool's call makes: the CLI's own patch once its result
 * gives one, else what its input asks for (`toolInputDiff.ts`).
 * Undefined for any other tool.
 */
export function changeOf(
	name: string,
	input: JsonObject,
	patch: ToolUseResult["patch"],
): readonly FileDiff[] | undefined {
	if (!FILE_TOOLS.has(name)) return undefined;
	if (patch !== undefined)
		return [{ path: patch.path, unifiedDiff: patch.hunks }];
	const diff = toolInputDiff(name, input);
	return diff === undefined ? undefined : [diff];
}

/** How the CLI says a failed command's exit code, before its output. */
const EXIT_CODE = /^Exit code (\d+)\n?/u;

/** How the CLI wraps its note of output it saved to a file. */
const PERSISTED = /<persisted-output>\n?([\s\S]*?)\n?<\/persisted-output>/u;

/**
 * A tool call's result, drawn as what it gave back: the blocks the model
 * read (text, images, tools it made available), with what the tool says of
 * its own result standing in where it says more — a command's streams and
 * exit code, a file tool's diff, output too large for the conversation.
 */
export function claudeToolOutput(
	tool: ToolEntry,
	block: Extract<UserBlock, { kind: "tool_result" }>,
	result: ToolUseResult,
): ToolOutput {
	const parts = block.parts.flatMap((part): ToolOutputPart[] =>
		part.kind === "unknown"
			? []
			: part.kind === "text"
				? [persistedPart(part.text, result)]
				: [part],
	);
	if (parts.some((part) => part.kind === "persisted")) return parts;
	const text = parts
		.flatMap((part) => (part.kind === "text" ? [part.text] : []))
		.join("\n");
	const others = parts.filter((part) => part.kind !== "text");
	if (tool.tool === "Bash") {
		const exit = block.isError ? EXIT_CODE.exec(text) : null;
		if (exit !== null) {
			return [
				{
					kind: "command",
					exitCode: Number(exit[1]),
					output: text.slice(exit[0].length),
					stderr: undefined,
					interrupted: false,
				},
				...others,
			];
		}
		if (result.stdout !== undefined) {
			return [
				{
					kind: "command",
					exitCode: undefined,
					output: result.stdout,
					stderr: result.stderr === "" ? undefined : result.stderr,
					interrupted: result.interrupted,
				},
				...others,
			];
		}
	}
	return parts;
}

/** A text that is the CLI's note of output it saved to a file, as that note; any other, as itself. */
function persistedPart(text: string, result: ToolUseResult): ToolOutputPart {
	const found = PERSISTED.exec(text);
	if (found === null) return { kind: "text", text };
	const inner = found[1]!;
	const preview = /\n\s*Preview[^\n]*:\n/u.exec(inner);
	return {
		kind: "persisted",
		note: (preview === null ? inner : inner.slice(0, preview.index)).trim(),
		path:
			result.persistedPath ??
			/saved to:\s*(\S+)/u.exec(inner)?.[1] ??
			undefined,
		preview:
			preview === null ? "" : inner.slice(preview.index + preview[0].length),
	};
}

/**
 * What the CLI is given as the answer to a question left unanswered. Its
 * protocol has a text for every question and hands it to the model as the
 * answer, so the text says that there is none; read back, it is no answer.
 */
export const UNANSWERED = "(回答なし: この質問には答えずに送信されました)";

/**
 * What the person answered, question by question, as the CLI recorded it: the
 * record the live answer, a replay and a resumed session all read.
 */
export function askedOf(answered: AnsweredQuestions): readonly AskedQuestion[] {
	return answered.questions.map((question) => ({
		question,
		answer: answerTo(
			question,
			givenAnswers(question, answered.answers[question.id] ?? UNANSWERED),
			answered.notes[question.id],
			false,
		),
	}));
}

/**
 * A question's answer as the answers it gives. A multi-select one's labels
 * come joined with `", "` — and a label, or the words written beside them,
 * may hold a `", "` too — so the joined answer is read back label by label:
 * the longest run of pieces that names an option is that option, and a run
 * that names none is what the person wrote.
 */
function givenAnswers(
	question: Question,
	answer: string | readonly string[],
): readonly string[] {
	if (answer === UNANSWERED) return [];
	if (typeof answer !== "string") return answer;
	if (!question.multiSelect) return [answer];
	const labels = new Set(question.options.map((option) => option.label));
	const pieces = answer.split(", ");
	const given: string[] = [];
	let written: string[] = [];
	let at = 0;
	while (at < pieces.length) {
		let end = pieces.length;
		while (end > at && !labels.has(pieces.slice(at, end).join(", "))) end -= 1;
		if (end === at) {
			written.push(pieces[at]!);
			at += 1;
			continue;
		}
		if (written.length > 0) given.push(written.join(", "));
		written = [];
		given.push(pieces.slice(at, end).join(", "));
		at = end;
	}
	if (written.length > 0) given.push(written.join(", "));
	return given;
}
