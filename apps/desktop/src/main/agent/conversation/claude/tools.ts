/**
 * Claude Code's tools, by name: what each acts on, how a request for one
 * reads and how a call of one is titled, and which of them DevHub treats
 * apart. Read by this adapter alone. What one of them says in its input or its
 * result past that is read where it is drawn: a file tool's change
 * (`toolInputDiff.ts`), and the plan, the subagent and the output of a call
 * (`toolCalls.ts`).
 */

import { PLAN_ASKED } from "../../../../model/requestChoices.js";
import {
	isJsonObject,
	type JsonObject,
	type JsonValue,
	finiteNumber,
} from "../../../../model/jsonValue.js";
import type {
	CallTarget,
	PlanStep,
	RequestNote,
	CallTitle,
} from "../../../../model/conversation.js";
import { firstLine, mcpToolTitle, titled, toolTitle } from "../toolTitle.js";
import { countedWords } from "../../../../model/amounts.js";

/** The tool whose permission request is a set of questions for the person. */
export const ASK_USER_QUESTION = "AskUserQuestion";

/** The tool that puts a plan before the person, whose request is agreed to or sent back. */
export const EXIT_PLAN_MODE = "ExitPlanMode";

/** The tool that sets the Agent's plan of steps. */
export const TODO_WRITE = "TodoWrite";

/** The tools of those schedules: the second is offered with the variable set too, so it is refused by name. */
export const SCHEDULE_TOOLS = ["CronCreate", "ScheduleWakeup"] as const;

/** The tool that runs a command. */
export const BASH_TOOL = "Bash";

/** The tool that starts a subagent, and the name it had. */
export const AGENT_TOOL = "Agent";
const TASK_TOOL = "Task";

/** The tools that start a subagent. */
export const SUBAGENT_TOOLS: ReadonlySet<string> = new Set([
	TASK_TOOL,
	AGENT_TOOL,
]);

export interface ToolInputShape {
	/** The key holding the target; the input must have it as text. */
	readonly target: string;
	/** What the target is, when it is not just text. */
	readonly as?: CallTarget["as"];
	/** Every other key the tool takes. An input with another is unknown. */
	readonly keys: readonly string[];
	readonly heading: (input: JsonObject) => string;
	readonly notes?: (input: JsonObject) => readonly (RequestNote | false)[];
}

const text = (value: JsonValue | undefined): string | undefined =>
	typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;

const within = (input: JsonObject): RequestNote | false => {
	const path = text(input.path);
	return path !== undefined && { text: "場所: ", path };
};

/** Which lines of a file a Read takes, when not the whole of it. */
function lines(input: JsonObject): RequestNote | false {
	const offset = finiteNumber(input.offset);
	const limit = finiteNumber(input.limit);
	if (offset === undefined && limit === undefined) return false;
	const from = offset ?? 1;
	if (limit === undefined) return { text: `${String(from)} 行目から` };
	return { text: `${String(from)}–${String(from + limit - 1)} 行目` };
}

/** What a plan asks leave to run once it is agreed to (`allowedPrompts`). */
function promptsAllowed(input: JsonObject): RequestNote | false {
	const prompts = Array.isArray(input.allowedPrompts)
		? input.allowedPrompts.flatMap((one) =>
				isJsonObject(one) ? (text(one.prompt) ?? []) : [],
			)
		: [];
	return (
		prompts.length > 0 && { text: `実行の許可も求める: ${prompts.join("、")}` }
	);
}

/** The tools a request is read of, and what each acts on. */
export const SHAPES: Readonly<Record<string, ToolInputShape>> = {
	[BASH_TOOL]: {
		target: "command",
		as: "command",
		keys: [
			"description",
			"timeout",
			"run_in_background",
			"dangerouslyDisableSandbox",
		],
		heading: (input) => text(input.description) ?? "コマンドを実行",
		notes: (input) => [
			input.run_in_background === true && { text: "バックグラウンドで実行" },
			input.dangerouslyDisableSandbox === true && {
				text: "サンドボックスの外",
				warning: true,
			},
		],
	},
	Read: {
		target: "file_path",
		as: "path",
		keys: ["offset", "limit", "pages"],
		heading: () => "ファイルを読む",
		notes: (input) => [
			lines(input),
			text(input.pages) !== undefined && {
				text: `ページ ${text(input.pages) ?? ""}`,
			},
		],
	},
	Edit: {
		target: "file_path",
		as: "path",
		keys: ["old_string", "new_string", "replace_all"],
		heading: () => "ファイルを編集",
		notes: (input) => [
			input.replace_all === true && { text: "すべての出現箇所" },
		],
	},
	MultiEdit: {
		target: "file_path",
		as: "path",
		keys: ["edits"],
		heading: () => "ファイルを編集",
		notes: (input) => [
			Array.isArray(input.edits) &&
				input.edits.length > 1 && {
					text: countedWords("変更", input.edits.length),
				},
		],
	},
	Write: {
		target: "file_path",
		as: "path",
		keys: ["content"],
		heading: () => "ファイルを書き込む",
	},
	NotebookEdit: {
		target: "notebook_path",
		as: "path",
		keys: ["cell_id", "new_source", "cell_type", "edit_mode"],
		heading: (input) =>
			input.edit_mode === "insert"
				? "ノートブックのセルを追加"
				: input.edit_mode === "delete"
					? "ノートブックのセルを削除"
					: "ノートブックのセルを編集",
	},
	WebFetch: {
		target: "url",
		keys: ["prompt"],
		heading: () => "Web ページを取得",
		notes: (input) => {
			const prompt = text(input.prompt);
			return [prompt !== undefined && { text: prompt }];
		},
	},
	WebSearch: {
		target: "query",
		keys: ["allowed_domains", "blocked_domains"],
		heading: () => "Web を検索",
		notes: (input) => [
			Array.isArray(input.allowed_domains) &&
				input.allowed_domains.length > 0 && {
					text: `${input.allowed_domains.join(", ")} のみ`,
				},
			Array.isArray(input.blocked_domains) &&
				input.blocked_domains.length > 0 && {
					text: `${input.blocked_domains.join(", ")} を除く`,
				},
		],
	},
	Glob: {
		target: "pattern",
		keys: ["path"],
		heading: () => "ファイルを探す",
		notes: (input) => [within(input)],
	},
	Grep: {
		target: "pattern",
		keys: [
			"path",
			"glob",
			"type",
			"output_mode",
			"-i",
			"-n",
			"-A",
			"-B",
			"-C",
			"context",
			"multiline",
			"head_limit",
			"offset",
		],
		heading: () => "ファイルの内容を検索",
		notes: (input) => [within(input)],
	},
	[EXIT_PLAN_MODE]: {
		target: "plan",
		as: "document",
		keys: ["planFilePath", "allowedPrompts"],
		heading: () => PLAN_ASKED,
		notes: (input) => {
			const path = text(input.planFilePath);
			return [
				promptsAllowed(input),
				path !== undefined && {
					text: "計画のファイル: ",
					path,
				},
			];
		},
	},
	Skill: {
		target: "skill",
		keys: ["args"],
		heading: () => "スキルを使う",
		notes: (input) => {
			const args = text(input.args);
			return [args !== undefined && { text: args }];
		},
	},
};

/**
 * What a call does, of a tool no request is read of (`SHAPES`) or that is not
 * titled by what it acts on; undefined when the input lacks the word.
 */
const TITLES: Readonly<
	Record<string, (input: JsonObject) => string | undefined>
> = {
	[TASK_TOOL]: field("description"),
	[AGENT_TOOL]: field("description"),
	SendMessage: (input) => {
		const to = firstLine(input.to) ?? firstLine(input.recipient);
		const summary = firstLine(input.summary);
		return to === undefined
			? undefined
			: summary === undefined
				? to
				: `${to} — ${summary}`;
	},
	Monitor: (input) => firstLine(input.description) ?? firstLine(input.command),
	TaskStop: (input) => firstLine(input.task_id) ?? firstLine(input.shell_id),
	TaskOutput: (input) => firstLine(input.task_id),
	TaskGet: (input) => firstLine(input.taskId),
	TaskCreate: (input) =>
		firstLine(input.subject) ?? firstLine(input.description),
	TaskUpdate: (input) => {
		const id = firstLine(input.taskId);
		const status = firstLine(input.status);
		return id === undefined
			? undefined
			: status === undefined
				? id
				: `${id} → ${status}`;
	},
	ToolSearch: field("query"),
	[ASK_USER_QUESTION]: (input) =>
		Array.isArray(input.questions) && isJsonObject(input.questions[0])
			? firstLine(input.questions[0].question)
			: undefined,
	// Tools whose title is their name: they take nothing that says more.
	ListAgents: () => undefined,
	[EXIT_PLAN_MODE]: () => undefined,
	[TODO_WRITE]: (input) => {
		const plan = todoPlan(input);
		return plan === undefined
			? undefined
			: `${plan.length} 件中 ${plan.filter((step) => step.status === "completed").length} 件完了`;
	},
};

/**
 * A tool whose name is the CLI's internal word, called in its row by the
 * human one. AskUserQuestion's row stands over the card asking the same
 * question, and its fold keeps the questions once answered: it is a
 * question, and says so. ExitPlanMode is the plan put before the person.
 */
const SPOKEN: Readonly<Record<string, string>> = {
	[ASK_USER_QUESTION]: "質問",
	[EXIT_PLAN_MODE]: "計画",
};

/**
 * A call's title. An MCP tool's name is `mcp__server__tool`, and one this does
 * not know is titled as any CLI's (`toolTitle`).
 */
export function claudeToolTitle(name: string, input: JsonObject): CallTitle {
	const mcp = /^mcp__(.+?)__(.+)$/u.exec(name);
	if (mcp !== null) return mcpToolTitle(mcp[1]!, mcp[2]!, input);
	const shown = Object.hasOwn(SPOKEN, name) ? SPOKEN[name]! : name;
	if (Object.hasOwn(TITLES, name)) return titled(shown, TITLES[name]!(input));
	if (Object.hasOwn(SHAPES, name))
		return titled(shown, firstLine(input[SHAPES[name]!.target]));
	return toolTitle(shown, input);
}

/**
 * The plan a TodoWrite call sets: each todo's words — in its present form
 * while it is under way — and status. Undefined for an input of another
 * shape, which is then drawn only as the input it is.
 */
export function todoPlan(input: JsonObject): readonly PlanStep[] | undefined {
	if (!Array.isArray(input.todos)) return undefined;
	const steps: PlanStep[] = [];
	for (const each of input.todos) {
		if (!isJsonObject(each)) return undefined;
		const { content, status, activeForm } = each;
		if (
			typeof content !== "string" ||
			(status !== "pending" &&
				status !== "in_progress" &&
				status !== "completed")
		)
			return undefined;
		steps.push({
			text:
				status === "in_progress" && typeof activeForm === "string"
					? activeForm
					: content,
			status,
		});
	}
	return steps;
}

function field(key: string): (input: JsonObject) => string | undefined {
	return (input) => firstLine(input[key]);
}
