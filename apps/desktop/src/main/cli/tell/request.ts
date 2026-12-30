/**
 * `devhub --tell`'s words, as the app receives them (`docs/devhub-cli.md`,
 * "What the command does"), made into a command.
 *
 * The paths are strings, never looked at on this disk: on a host they are paths
 * on the host, and the service resolves them on the machine the request names.
 */

import { isOneOf } from "../../../model/oneOf.js";
import { readPaneArgs } from "../../../model/paneCommands.js";
import { Refusal } from "../../../model/refusal.js";
import type { TellFlag } from "../../../model/tellArguments.js";
import { BROWSER_VERB_CARDS } from "../../../model/browserVerbCards.js";
import { ownTakes } from "../../../model/verbCards.js";
import { posix } from "node:path";
import { expandPath } from "../resolve.js";
import { STDIN_TEXT } from "../../../model/argumentWords.js";
import {
	parseTellArguments,
	tellHelp,
	type TellAttachment,
	type TellCommand,
	type TellVerb,
	type TellParse,
	PANE_VERBS,
	type PaneVerb,
} from "./command.js";
import { argumentField } from "./line.js";
import { isHomePath } from "../../../model/homePath.js";

export type TellWords =
	| TellParse
	| { readonly kind: "help"; readonly usage: string }
	/**
	 * The command is to read these and ask again (`docs/devhub-cli.md`,
	 * "Protocol").
	 */
	| { readonly kind: "needs-stdin" }
	| { readonly kind: "needs-files"; readonly paths: readonly string[] };

export function tellFromWords(
	argv: readonly string[],
	cwd: string,
	home: string,
	stdin: string | undefined,
	files?: Readonly<Record<string, string>>,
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
	const take = stdinTaker(command);
	if (take !== undefined) {
		if (stdin === undefined) return { kind: "needs-stdin" };
		try {
			command = take(stdin);
		} catch (failure) {
			if (!(failure instanceof Refusal)) throw failure;
			return { kind: "invalid", message: failure.message };
		}
	}
	command = expandTellPaths(command, cwd, home);
	if (isPaneLine(command))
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

function isPaneLine(
	command: TellCommand,
): command is Extract<TellCommand, { verb: PaneVerb }> {
	return isOneOf(PANE_VERBS, command.verb);
}

const ATTACHING_VERBS = [
	"escalation-new",
	"escalation-edit",
	"task-done",
] as const;

type Attaching = Extract<
	TellCommand,
	{ verb: (typeof ATTACHING_VERBS)[number] }
>;

function attaches(command: TellCommand): command is Attaching {
	return isOneOf(ATTACHING_VERBS, command.verb);
}

function withEachAttached(
	command: Attaching,
	to: (one: TellAttachment) => TellAttachment,
): TellCommand {
	return command.attachments === undefined
		? command
		: { ...command, attachments: command.attachments.map(to) };
}

function isBrowsers(
	command: TellCommand,
): command is Extract<TellCommand, { verb: `browser-${string}` }> {
	return Object.hasOwn(BROWSER_VERB_CARDS, command.verb);
}

function attachedPaths(command: TellCommand): readonly string[] {
	// Read by the `devhub` that asked, never by DevHub (`docs/devhub-cli.md`,
	// "Files are read where the command runs").
	if (command.verb === "settings-check")
		return command.file === undefined ? [] : [command.file];
	if (command.verb === "browser-run")
		return command.source === undefined ? [command.filename] : [];
	return [
		...new Set(
			((attaches(command) ? command.attachments : undefined) ?? []).flatMap(
				(one) => (one.kind === "path" ? [one.path] : []),
			),
		),
	];
}

function withAttachedFiles(
	command: TellCommand,
	files: Readonly<Record<string, string>>,
): TellCommand {
	const textOf = (path: string) =>
		Buffer.from(files[path]!, "base64").toString("utf8");
	if (attaches(command))
		return withEachAttached(command, (one) =>
			one.kind === "path"
				? { ...one, kind: "file", base64: files[one.path]! }
				: one,
		);
	switch (command.verb) {
		case "settings-check":
			return command.file === undefined
				? command
				: { ...command, source: textOf(command.file) };
		case "browser-run":
			return command.source === undefined
				? { ...command, source: textOf(command.filename) }
				: command;
		default:
			return command;
	}
}

function expandTellPaths(
	command: TellCommand,
	cwd: string,
	home: string,
): TellCommand {
	if (attaches(command))
		return withEachAttached(command, (one) =>
			one.kind === "path"
				? { ...one, path: posix.normalize(expandPath(one.path, cwd, home)) }
				: one,
		);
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
 * A `<w>` spelled as a relative path made absolute against the cwd it was typed
 * in. Ids, names and absolute roots pass through.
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

function pipedFlags(verb: TellVerb): readonly TellFlag[] {
	return (ownTakes(verb).flags ?? []).filter((one) => one.stdin === true);
}

function pipedInto(command: TellCommand): readonly TellFlag[] {
	const record = command as unknown as Readonly<Record<string, unknown>>;
	return pipedFlags(command.verb).filter(
		(flag) => record[argumentField(flag)] === STDIN_TEXT,
	);
}

function typedPiped(flag: TellFlag): string {
	return `--${flag.name} -`;
}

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

/** What makes `command` of the text piped in; undefined: it reads none. */
function stdinTaker(
	command: TellCommand,
): ((stdin: string) => TellCommand) | undefined {
	const textOf = (stdin: string) => stdin.replace(/\n$/, "");
	switch (command.verb) {
		case "browser-run":
			return command.filename === STDIN_TEXT
				? (stdin) => ({ ...command, filename: "stdin", source: stdin })
				: undefined;
		case "term":
			// As piped: `paste` keeps its last newline, `type` drops the pipe's.
			return termReadsStdin(command.words)
				? (stdin) => ({ ...command, stdin })
				: undefined;
		case "secrets-set":
			// A key has no whitespace of its own: a pasted line's ends are not it.
			return (stdin) => ({ ...command, value: stdin.trim() });
		case "secrets-logins-add":
			// A password may have spaces of its own: only the pipe's newline goes.
			return (stdin) => ({ ...command, value: textOf(stdin) });
		case "secrets-logins-edit":
			return command.password
				? (stdin) => ({ ...command, value: textOf(stdin) })
				: undefined;
		default: {
			const flags = pipedInto(command);
			if (flags.length === 0) return undefined;
			return (stdin) => {
				const text = textOf(stdin);
				return {
					...command,
					...Object.fromEntries(
						flags.map((flag) => [
							argumentField(flag),
							flag.reads?.(text, `--${flag.name}`) ?? text,
						]),
					),
				} as TellCommand;
			};
		}
	}
}

function termReadsStdin(words: readonly string[]): boolean {
	const read = readPaneArgs("term", words);
	return read.kind === "request" && "stdin" in read.request;
}
