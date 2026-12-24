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

import { readPaneArgs } from "../../../model/paneCommands.js";
import { Refusal } from "../../../model/refusal.js";
import type { TellFlag } from "../../../model/tellArguments.js";
import { cardOf } from "../../../model/verbCards.js";
import { posix } from "node:path";
import { expandPath } from "../resolve.js";
import { STDIN_TEXT } from "../../../model/argumentWords.js";
import {
	parseTellArguments,
	tellHelp,
	type TellAttachment,
	type TellCommand,
	type TellVerb,
} from "./command.js";
import { argumentField } from "./line.js";
import { isHomePath } from "../../../model/homePath.js";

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
	 * The words name files (`--attach PATH`, a script, a settings file): the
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
		return { kind: "help", usage: tellHelp(parsed.command.of) };
	}
	let command: TellCommand = parsed.command;
	const stdinProblem = stdinTextProblem(command, stdin);
	if (stdinProblem !== undefined)
		return { kind: "invalid", message: stdinProblem };
	if (readsStdin(command)) {
		if (stdin === undefined) return { kind: "needs-stdin" };
		try {
			command = withStdinText(command, stdin);
		} catch (failure) {
			// What was piped in is not what the argument is.
			if (!(failure instanceof Refusal)) throw failure;
			return { kind: "invalid", message: failure.message };
		}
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
	if (isBrowsers(command) || command.verb === "secrets-exec")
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

/** Whether it is one of `browser`'s. */
function isBrowsers(
	command: TellCommand,
): command is Extract<TellCommand, { verb: `browser-${string}` }> {
	return command.verb.startsWith("browser-");
}

/** The files the command names to be read, by absolute path, each once. */
function attachedPaths(command: TellCommand): readonly string[] {
	// A script and a settings file are read where the command ran, by whoever
	// ran it: a host's own file there, and none of DevHub's machine's.
	if (command.verb === "settings-check")
		return command.file === undefined ? [] : [command.file];
	if (command.verb === "browser-run")
		return command.source === undefined ? [command.filename] : [];
	return [
		...new Set(
			attachmentsOf(command).flatMap((one) =>
				one.kind === "path" ? [one.path] : [],
			),
		),
	];
}

/** Each of those paths, with the bytes the command read of it. */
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
	const textOf = (path: string) =>
		Buffer.from(files[path]!, "base64").toString("utf8");
	switch (command.verb) {
		case "settings-check":
			return command.file === undefined
				? command
				: { ...command, source: textOf(command.file) };
		case "escalation-new":
		case "escalation-edit":
		case "task-done":
			return command.attachments === undefined
				? command
				: { ...command, attachments: filled(command.attachments)! };
		case "browser-run":
			return command.source === undefined
				? { ...command, source: textOf(command.filename) }
				: command;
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
		case "browser-run":
			return command.source === undefined
				? {
						...command,
						filename: posix.normalize(expandPath(command.filename, cwd, home)),
					}
				: command;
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
		isHomePath(workspace)
		? posix.normalize(expandPath(workspace, cwd, home))
		: workspace;
}

/** The flags of a verb that a `-` may stand for the text of, as its card says (`TellFlag.stdin`). */
function pipedFlags(verb: TellVerb): readonly TellFlag[] {
	const card = cardOf(verb);
	return card !== undefined && "takes" in card
		? (card.takes.flags ?? []).filter((one) => one.stdin === true)
		: [];
}

/**
 * The texts of this command that are `-`: what is piped in is read for them.
 * A verb that reads stdin on its own terms (`term`'s words, `browser run`'s script,
 * `secrets set`'s value) is in `readsStdin` and `withStdinText`.
 */
function pipedInto(command: TellCommand): readonly TellFlag[] {
	const record = command as unknown as Readonly<Record<string, unknown>>;
	return pipedFlags(command.verb).filter(
		(flag) => record[argumentField(flag)] === STDIN_TEXT,
	);
}

/** A flag whose text is piped in, for a refusal that names what was typed. */
function typedPiped(flag: TellFlag): string {
	return `--${flag.name} -`;
}

/**
 * Why piped text cannot stand where `-` did, if it cannot: one stdin read
 * for two `-`, or nothing piped in. An empty report is never what was meant.
 */
function stdinTextProblem(
	command: TellCommand,
	stdin: string | undefined,
): string | undefined {
	const flags = pipedInto(command);
	if (flags.length > 1)
		return `${flags.map(typedPiped).join(" と ")}: 標準入力から渡せる文は 1 つだけです。ほかはコマンドラインに書いてください。`;
	if (stdin === undefined || flags.length === 0) return undefined;
	if (stdin.trim() === "")
		return `${typedPiped(flags[0]!)} は文を標準入力から読みますが、何も渡されていません (空でした)。文を渡してください (例: … ${typedPiped(flags[0]!)} < report.md)。`;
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
		case "browser-run":
			return { ...command, filename: "stdin", source: stdin };
		case "term":
			// As piped: `paste` keeps its last newline, `type` drops the pipe's.
			return termReadsStdin(command.words) ? { ...command, stdin } : command;
		case "secrets-set":
			// A key has no whitespace of its own: a pasted line's ends are not it.
			return { ...command, value: stdin.trim() };
		case "secrets-logins-add":
			// A password may have spaces of its own: only the pipe's newline goes.
			return { ...command, value: text };
		case "secrets-logins-edit":
			return command.password ? { ...command, value: text } : command;
		default: {
			const flags = pipedInto(command);
			if (flags.length === 0) return command;
			return {
				...command,
				...Object.fromEntries(
					flags.map((flag) => [
						argumentField(flag),
						flag.reads?.(text, `--${flag.name}`) ?? text,
					]),
				),
			} as TellCommand;
		}
	}
}

function readsStdin(command: TellCommand): boolean {
	switch (command.verb) {
		case "browser-run":
			return command.filename === STDIN_TEXT;
		case "secrets-set":
		case "secrets-logins-add":
			return true;
		case "secrets-logins-edit":
			return command.password;
		case "term":
			return termReadsStdin(command.words);
		default:
			return pipedInto(command).length > 0;
	}
}

/** `term type <pane> -` and `term paste <pane> -`: the text is what is piped in. */
function termReadsStdin(words: readonly string[]): boolean {
	return "stdin" in readPaneArgs("term", words);
}
