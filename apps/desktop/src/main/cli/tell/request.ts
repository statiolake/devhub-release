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

import { browserReadsStdin } from "../../browser/cliCommand.js";
import { posix } from "node:path";
import { expandPath } from "../resolve.js";
import {
	parseTellArguments,
	STDIN_TEXT,
	TELL_USAGE,
	type TellAttachment,
	type TellCommand,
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
	 * The words attach files (`--attach PATH`, `attachment add PATH`): the
	 * command is to read these, on its machine, and ask again with `files`.
	 */
	| { readonly kind: "needs-files"; readonly paths: readonly string[] };

export function tellFromWords(
	argv: readonly string[],
	cwd: string,
	home: string,
	stdin: string | undefined,
	files?: Readonly<Record<string, string>>,
): TellWords {
	const parsed = parseTellArguments(argv);
	if (parsed.kind === "invalid") return parsed;
	if (parsed.command.verb === "help") {
		return { kind: "help", usage: TELL_USAGE };
	}
	let command: TellCommand = parsed.command;
	if (readsStdin(command)) {
		if (stdin === undefined) return { kind: "needs-stdin" };
		command = withStdinText(command, stdin);
	}
	command = expandTellPaths(command, cwd, home);
	if (command.verb === "browser") command = { ...command, cwd };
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
		case "attachment-add":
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
			return { ...command, attachments: filled(command.attachments)! };
		case "attachment-add":
			return { ...command, attachments: filled(command.attachments)! };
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
		case "workspace-open":
			return { ...command, path: expandPath(command.path, cwd, home) };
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
			return command.attachments === undefined
				? command
				: {
						...command,
						attachments: expandAttachments(command.attachments, cwd, home)!,
					};
		case "attachment-add":
			return {
				...command,
				attachments: expandAttachments(command.attachments, cwd, home)!,
			};
		case "sessions":
		case "agent-resume":
			return {
				...command,
				...(command.workspace === undefined
					? {}
					: {
							workspace: expandWorkspacePath(command.workspace, cwd, home),
						}),
				...(command.folder === undefined
					? {}
					: { folder: posix.normalize(expandPath(command.folder, cwd, home)) }),
			};
		case "agents":
		case "agent-new":
		case "issue-assign":
		case "agent-wait-many":
		case "session-meta":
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
		case "agent-send":
		case "orchestrator-emit":
			return command.text === STDIN_TEXT ? { ...command, text } : command;
		case "task-edit":
			return command.memo === STDIN_TEXT ? { ...command, memo: text } : command;
		case "agent-resume":
		case "agent-new":
		case "issue-assign":
		case "orchestrator-start":
			return command.prompt === STDIN_TEXT
				? { ...command, prompt: text }
				: command;
		case "escalation-new":
			return command.body === STDIN_TEXT ? { ...command, body: text } : command;
		case "review-done":
			return command.note === STDIN_TEXT ? { ...command, note: text } : command;
		case "review-verdict":
			return command.findings === STDIN_TEXT
				? { ...command, findings: text }
				: command;
		case "browser":
			// Exactly as piped: the text an Agent types, or the function it runs.
			return browserReadsStdin(command.words) ? { ...command, stdin } : command;
		case "secrets-set":
			// A key has no whitespace of its own: a pasted line's ends are not it.
			return { ...command, value: stdin.trim() };
		default:
			return command;
	}
}

function readsStdin(command: TellCommand): boolean {
	switch (command.verb) {
		case "agent-send":
		case "orchestrator-emit":
			return command.text === STDIN_TEXT;
		case "task-edit":
			return command.memo === STDIN_TEXT;
		case "agent-resume":
		case "agent-new":
		case "issue-assign":
		case "orchestrator-start":
			return command.prompt === STDIN_TEXT;
		case "escalation-new":
			return command.body === STDIN_TEXT;
		case "review-done":
			return command.note === STDIN_TEXT;
		case "review-verdict":
			return command.findings === STDIN_TEXT;
		case "browser":
			return browserReadsStdin(command.words);
		case "secrets-set":
			return true;
		default:
			return false;
	}
}
