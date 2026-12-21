/**
 * `devhub --tell`'s words, as the app receives them, made into a command.
 *
 * The `devhub` command (`cli/`, Go) parses nothing after `--tell`: it sends
 * the words as typed, the directory they were typed in and that machine's
 * home, and — when this says a `-` stood for text — what was piped in. This
 * is the half of the old TypeScript command that read them: the parser, the
 * paths made absolute where they were typed, and the text put where `-`
 * stood. It runs here, beside the service that executes the verbs, so the
 * vocabulary has one reader (`docs/devhub-cli.md`).
 *
 * The paths are strings, never looked at on this disk: on a host they are
 * paths on the host, and the service resolves them on the machine the
 * request names.
 */

import { readArgs } from "../../../model/commandLine.js";
import { TERM_DECLARATION } from "../../../model/paneCommands.js";
import { browserReadsStdin } from "../../browser/cliCommand.js";
import { posix } from "node:path";
import { expandPath } from "../resolve.js";
import {
	parseTellArguments,
	STDIN_TEXT,
	TELL_USAGE,
	type TellAttachment,
	type TellCommand,
	type TellVerb,
} from "./command.js";

export type TellWords =
	| {
			readonly kind: "tell";
			readonly command: TellCommand;
			readonly json: boolean;
			readonly as?: string;
	  }
	/** `--tell help`: the usage, which is an answer rather than a command. */
	| { readonly kind: "help"; readonly usage: string }
	/** A command line DevHub refuses: printed with the hint, exit 2. */
	| { readonly kind: "invalid"; readonly message: string }
	/**
	 * A `-` stands for text and nothing piped in was sent: the command is to
	 * read its stdin and ask again. Asked for rather than read whenever a `-`
	 * appears, so a `devhub` whose stdin is a pipe nobody writes to never
	 * blocks on it for a `-` that was not text.
	 */
	| { readonly kind: "needs-stdin" }
	/**
	 * The words attach files (`--attach PATH`): the
	 * command is to read these, on its machine, and ask again with `files`.
	 */
	| { readonly kind: "needs-files"; readonly paths: readonly string[] };

export function tellFromWords(
	argv: readonly string[],
	cwd: string,
	home: string,
	stdin: string | undefined,
	files?: Readonly<Record<string, string>>,
	/** The asking `devhub`'s controlling terminal (`/dev/pts/3`). */
	tty?: string,
): TellWords {
	const parsed = parseTellArguments(argv);
	if (parsed.kind === "invalid") return parsed;
	if (parsed.command.verb === "help") {
		return { kind: "help", usage: TELL_USAGE };
	}
	let command: TellCommand = parsed.command;
	const stdinProblem = stdinTextProblem(command, stdin);
	if (stdinProblem !== undefined)
		return { kind: "invalid", message: stdinProblem };
	if (readsStdin(command)) {
		if (stdin === undefined) return { kind: "needs-stdin" };
		command = withStdinText(command, stdin);
	}
	command = expandTellPaths(command, cwd, home);
	if (
		command.verb === "pane" ||
		command.verb === "pane-read" ||
		command.verb === "term" ||
		command.verb === "term-read"
	)
		command = {
			...command,
			cwd,
			...(tty === undefined ? {} : { tty }),
		};
	if (command.verb === "browser" || command.verb === "secrets-exec")
		command = { ...command, cwd };
	const wanted = attachedPaths(command);
	if (wanted.length > 0) {
		const missing = wanted.filter((path) => files?.[path] === undefined);
		if (missing.length > 0) return { kind: "needs-files", paths: wanted };
		command = withAttachedFiles(command, files!);
	}
	return {
		kind: "tell",
		command,
		json: parsed.json,
		...(parsed.as === undefined ? {} : { as: parsed.as }),
	};
}

function attachmentsOf(command: TellCommand): readonly TellAttachment[] {
	switch (command.verb) {
		case "escalation-new":
		case "escalation-edit":
		case "task-done":
			return command.attachments ?? [];
		default:
			return [];
	}
}

/** `browser run <file>`: the script, read where the command ran (a host's own file there). */
function browserScriptPath(command: TellCommand): string | undefined {
	if (command.verb !== "browser") return undefined;
	const at = scriptWordAt(command.words);
	const path = at === undefined ? undefined : command.words[at];
	return path === undefined || path === "-" ? undefined : path;
}

/** Where in `run`'s words the script is: the one word that is not `--timeout` or its value. */
function scriptWordAt(words: readonly string[]): number | undefined {
	if (words[0] !== "run") return undefined;
	for (let at = 1; at < words.length; at += 1) {
		const word = words[at]!;
		if (word === "--timeout") at += 1;
		else if (!word.startsWith("--")) return at;
	}
	return undefined;
}

/** The files the command attaches, by absolute path, each once. */
function attachedPaths(command: TellCommand): readonly string[] {
	const script = browserScriptPath(command);
	if (script !== undefined) return [script];
	return [
		...new Set(
			attachmentsOf(command).flatMap((one) =>
				one.kind === "path" ? [one.path] : [],
			),
		),
	];
}

/** Each attached path, with the bytes the command read of it. */
function withAttachedFiles(
	command: TellCommand,
	files: Readonly<Record<string, string>>,
): TellCommand {
	const filled = (all: readonly TellAttachment[] | undefined) =>
		all?.map(
			(one): TellAttachment =>
				one.kind === "path"
					? { ...one, kind: "file", base64: files[one.path]! }
					: one,
		);
	switch (command.verb) {
		case "escalation-new":
		case "escalation-edit":
		case "task-done":
			return command.attachments === undefined
				? command
				: { ...command, attachments: filled(command.attachments)! };
		case "browser": {
			const script = browserScriptPath(command);
			return script === undefined
				? command
				: { ...command, files: { [script]: files[script]! } };
		}
		default:
			return command;
	}
}

function expandAttachments(
	all: readonly TellAttachment[] | undefined,
	cwd: string,
	home: string,
): readonly TellAttachment[] | undefined {
	return all?.map((one) =>
		one.kind === "path"
			? { ...one, path: posix.normalize(expandPath(one.path, cwd, home)) }
			: one,
	);
}

/** The paths a `--tell` names, made absolute where the command was typed. */
function expandTellPaths(
	command: TellCommand,
	cwd: string,
	home: string,
): TellCommand {
	switch (command.verb) {
		case "workspace-open": {
			// A bare word may be an open Workspace's id, which the app (not
			// this cwd) resolves; one spelled as a path is only a path.
			const path = expandPath(command.path, cwd, home);
			return /^[~./]/u.test(command.path)
				? { ...command, path }
				: { ...command, path, typed: command.path };
		}
		case "settings-check":
			return command.file === undefined
				? command
				: { ...command, file: expandPath(command.file, cwd, home) };
		case "orchestrator-start":
			return command.root === undefined
				? command
				: { ...command, root: expandPath(command.root, cwd, home) };
		case "browser": {
			const at = scriptWordAt(command.words);
			if (at === undefined || command.words[at] === "-") return command;
			const words = [...command.words];
			words[at] = posix.normalize(expandPath(words[at]!, cwd, home));
			return { ...command, words };
		}
		case "link":
			return command.kind === "file" && command.target !== undefined
				? { ...command, target: expandPath(command.target, cwd, home) }
				: command;
		case "escalation-new":
		case "escalation-edit":
		case "task-done":
			return command.attachments === undefined
				? command
				: {
						...command,
						attachments: expandAttachments(command.attachments, cwd, home)!,
					};
		case "session-list":
		case "agent-resume":
		case "agent-list":
		case "agent-new":
		case "issue-assign":
		case "agent-wait-many":
		case "session-meta":
		case "group-show":
			return command.workspace === undefined
				? command
				: {
						...command,
						workspace: expandWorkspacePath(command.workspace, cwd, home),
					};
		default:
			return command;
	}
}

/**
 * A `<w>` spelled as a relative path (`.`, `./x`, `~/x`) made absolute
 * against the cwd it was typed in. Ids, names and absolute roots pass through.
 */
export function expandWorkspacePath(
	workspace: string,
	cwd: string,
	home: string,
): string {
	return workspace === "." ||
		workspace === ".." ||
		workspace.startsWith("./") ||
		workspace.startsWith("../") ||
		workspace === "~" ||
		workspace.startsWith("~/")
		? posix.normalize(expandPath(workspace, cwd, home))
		: workspace;
}

/** One verb's command. */
type CommandOf<V extends TellVerb> = TellCommand extends infer C
	? C extends { readonly verb: infer W }
		? V extends W
			? C
			: never
		: never
	: never;

/** The fields of a verb's command that hold a string: where text can stand. */
type StringField<V extends TellVerb> = {
	[K in keyof CommandOf<V>]-?: K extends "verb"
		? never
		: CommandOf<V>[K] extends string | undefined
			? K
			: never;
}[keyof CommandOf<V>];

/**
 * Which `-` is text, for every verb: the fields where a `-` stands for what
 * is piped in, or `own` for a verb that reads stdin on its own terms
 * (`browser`'s words, `secrets set`'s value). The one statement of it —
 * `readsStdin` and `withStdinText` both read it — and a `Record` over every
 * verb, so a verb added without saying which of its texts may be `-` does
 * not compile (#185: `trouble --body -` was missing from two hand-kept lists).
 */
export const STDIN_TEXT_FIELDS: {
	readonly [V in TellVerb]: readonly StringField<V>[] | "own";
} = {
	help: [],
	skill: [],
	"settings-check": [],
	"workspace-list": [],
	"workspace-open": [],
	"workspace-close": [],
	"workspace-show": [],
	"workspace-manage": [],
	"agent-list": [],
	"profile-list": [],
	"issue-actions": [],
	"agent-rename": [],
	"agent-meta": [],
	"agent-new": ["prompt"],
	"agent-manage": [],
	"issue-assign": ["prompt"],
	"agent-show": [],
	"agent-wait": [],
	"agent-wait-many": [],
	"agent-read": [],
	"agent-send": ["text"],
	"agent-interrupt": [],
	"agent-goal": ["text"],
	"group-ask": [],
	"group-show": [],
	"agent-requests": [],
	"agent-forward": ["note"],
	"agent-answer": ["text"],
	"agent-stop": [],
	"agent-restart": [],
	"session-list": [],
	"session-meta": [],
	"agent-resume": ["prompt"],
	pane: "own",
	"pane-read": "own",
	term: "own",
	"term-read": "own",
	browser: "own",
	"command-list": [],
	usage: [],
	"secrets-set": "own",
	"secrets-list": [],
	"agent-access": [],
	"terminal-access": [],
	"secrets-delete": [],
	"secrets-refs": [],
	"secrets-migrate": [],
	"secrets-logins-add": "own",
	"secrets-logins-edit": "own",
	"secrets-logins-remove": [],
	"secrets-logins-list": [],
	"secrets-approve": [],
	"secrets-log": [],
	"secrets-exec": [],
	"secrets-askpass": "own",
	"extensions-list": [],
	"extensions-update": [],
	"extensions-forget": [],
	"debug-keys": [],
	perf: [],
	"debug-cpu-profile": [],
	"usage-tokens": [],
	run: [],
	focus: [],
	link: [],
	notify: ["text"],
	"escalation-edit": ["body"],
	"trouble-new": ["body"],
	"trouble-list": [],
	"trouble-show": [],
	"trouble-separate": ["reason"],
	"trouble-resolve": ["reason"],
	"trouble-pass": ["reason"],
	"trouble-edit": ["body"],
	"memory-show": [],
	"memory-edit": ["text"],
	"memory-forget": [],
	"escalation-new": ["body"],
	decoy: [],
	"escalation-screen": ["reason", "text"],
	"escalation-show": [],
	"escalation-reraise": [],
	"escalation-list": [],
	"escalation-withdraw": ["note"],
	"task-new": [],
	"task-edit": [],
	"task-deadline": [],
	"task-after": [],
	"task-before": [],
	"task-deps-set": [],
	"task-plan": [],
	"task-gate-new": ["note"],
	"task-gate-pass": ["note"],
	"task-priority": [],
	"orchestrator-forks-stop": [],
	"task-gate-wait": ["note"],
	"task-gate-edit": ["note"],
	"task-gate-remove": [],
	"task-link": [],
	"task-unlink": [],
	"task-bind": [],
	"task-unbind": [],
	"task-primary": [],
	"task-done": ["body"],
	"task-drop": [],
	"task-cleanup": [],
	"task-show": [],
	"task-workflow-enter": [],
	"task-list": [],
	board: [],
	status: [],
	"orchestrator-start": ["prompt"],
	"orchestrator-status": [],
	"orchestrator-stop": [],
	"orchestrator-restart": [],
	"orchestrator-pause": [],
	"orchestrator-resume": [],
	"orchestrator-mode": [],
	"orchestrator-recheck": [],
	"orchestrator-forks": [],
	"orchestrator-forks-drop": [],
	"orchestrator-events": [],
	"orchestrator-emit": ["text"],
	"orchestrator-timer-list": [],
};

/** The fields of this command that are `-`: the text to read from stdin. */
function stdinFieldsOf(command: TellCommand): readonly string[] {
	const fields = STDIN_TEXT_FIELDS[command.verb];
	if (fields === "own") return [];
	const record = command as unknown as Readonly<Record<string, unknown>>;
	return (fields as readonly string[]).filter(
		(field) => record[field] === STDIN_TEXT,
	);
}

/** The flag a text field is given by (`TEXT_RULE`: each is `--<field>`), for a refusal that names what was typed. */
function flagOf(field: string): string {
	return `--${field} -`;
}

/**
 * Why piped text cannot stand where `-` did, if it cannot: one stdin read
 * for two `-`, or nothing piped in. An empty report is never what was meant.
 */
function stdinTextProblem(
	command: TellCommand,
	stdin: string | undefined,
): string | undefined {
	const fields = stdinFieldsOf(command);
	if (fields.length > 1)
		return `${fields.map((field) => flagOf(field)).join(" and ")}: only one text can be read from what is piped in; give the others on the command line.`;
	if (stdin === undefined || fields.length === 0) return undefined;
	if (stdin.trim() === "")
		return `${flagOf(fields[0]!)} reads the text from what is piped in, and nothing was piped in (an empty input): pipe the text, e.g. '... ${flagOf(fields[0]!)} < report.md'.`;
	return undefined;
}

/**
 * Text given as `-` is what is piped in: a prompt or a message too long, or
 * too full of quotes, for a command line. One trailing newline is the pipe's,
 * not the text's.
 */
export function withStdinText(
	command: TellCommand,
	stdin: string,
): TellCommand {
	const text = stdin.replace(/\n$/, "");
	switch (command.verb) {
		case "browser":
			// Exactly as piped: the text an Agent types, or the function it runs.
			return browserReadsStdin(command.words) ? { ...command, stdin } : command;
		case "pane":
		case "pane-read":
		case "term":
		case "term-read":
			// As piped: `paste` keeps its last newline, `type` drops the pipe's.
			return paneReadsStdin(command.words) ? { ...command, stdin } : command;
		case "secrets-set":
			// A key has no whitespace of its own: a pasted line's ends are not it.
			return { ...command, value: stdin.trim() };
		case "secrets-logins-add":
			// A password may have spaces of its own: only the pipe's newline goes.
			return { ...command, value: text };
		case "secrets-logins-edit":
			return command.password ? { ...command, value: text } : command;
		case "secrets-askpass":
			// DevHub's own ssh's token: nothing but the token is piped.
			return command.own ? { ...command, token: stdin.trim() } : command;
		default: {
			const fields = stdinFieldsOf(command);
			if (fields.length === 0) return command;
			return {
				...command,
				...Object.fromEntries(fields.map((field) => [field, text])),
			} as TellCommand;
		}
	}
}

function readsStdin(command: TellCommand): boolean {
	switch (command.verb) {
		case "browser":
			return browserReadsStdin(command.words);
		case "secrets-set":
		case "secrets-logins-add":
			return true;
		case "secrets-logins-edit":
			return command.password;
		case "secrets-askpass":
			return command.own;
		case "pane":
		case "pane-read":
		case "term":
		case "term-read":
			return paneReadsStdin(command.words);
		default:
			return stdinFieldsOf(command).length > 0;
	}
}

/** `term type <pane> -` and `term paste <pane> -`: the text is what is piped in. */
function paneReadsStdin(words: readonly string[]): boolean {
	if (words[0] !== "type" && words[0] !== "paste") return false;
	const read = readArgs(TERM_DECLARATION, words);
	const text = read.kind === "run" ? read.invocation.arguments.text : undefined;
	return Array.isArray(text) && text.length === 1 && text[0] === "-";
}
