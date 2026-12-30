/**
 * OpenCode's sessions, read through the CLI's own documented commands, never
 * its storage.
 *
 * `opencode session list --format json` and `opencode export <session>` were
 * read from opencode 1.19.6 run without an account (`fixtures/README.md`).
 */

import {
	newestFirst,
	type PastSession,
	type PreviewLine,
} from "../../../../model/pastSession.js";
import { isJsonObject } from "../../../../model/jsonValue.js";
import type { SessionId } from "../../../../model/ids.js";
import {
	SessionNotResumable,
	ENDED_OR_NOT_YET,
	processesLooked,
} from "../failures.js";
import {
	listedId,
	askMachine,
	clippedLine,
	previewed,
	mustAnswer,
	type ProfileOnMachine,
} from "../sessionReading.js";
import { isWithin } from "../../../../model/pathWithin.js";
import { stripSlashes } from "../../../../model/pathNames.js";
import { profileRun, withSecretReader } from "../../../secrets/secretLaunch.js";
import { OperationDeadline } from "../../../terminal/command.js";
import { CancellationToken } from "../../../terminal/ports.js";
import { STDERR_KEPT } from "../../../../model/programSaid.js";

interface OpencodeListedSession {
	readonly id: SessionId;
	readonly title: string;
	readonly updated: number | undefined;
	readonly directory: string | undefined;
}

/** The CLI prints nothing at all for a project with no session. */
export function parseOpencodeListing(
	stdout: string,
): readonly OpencodeListedSession[] {
	const text = stdout.trim();
	if (text.length === 0) return [];
	const value: unknown = JSON.parse(text);
	if (!Array.isArray(value)) {
		throw new Error("opencode session list did not print a list");
	}
	return value.flatMap((each): OpencodeListedSession[] => {
		if (!isJsonObject(each)) return [];
		const id = listedId("opencode", each["id"]);
		if (id === undefined) return [];
		return [
			{
				id,
				title: typeof each["title"] === "string" ? each["title"] : "",
				updated:
					typeof each["updated"] === "number" ? each["updated"] : undefined,
				directory:
					typeof each["directory"] === "string" ? each["directory"] : undefined,
			},
		];
	});
}

/**
 * The listed sessions that ran in `cwd`, or in any of `roots` (a repository's
 * checkouts), newest first. OpenCode goes on with a session in any directory it
 * is started in, so every one is resumable here.
 */
export function opencodePastSessions(
	listed: readonly OpencodeListedSession[],
	cwd: string,
	roots: readonly string[],
	limit: number,
): readonly PastSession[] {
	return listed
		.filter(
			(session) =>
				session.directory !== undefined &&
				[cwd, ...roots].some((root) =>
					isWithin(session.directory!, stripSlashes(root)),
				),
		)
		.map((session) => ({
			id: session.id,
			title: clippedLine(session.title) || session.id,
			updatedAt: session.updated,
			cwd: session.directory,
			branch: undefined,
			resumableHere: true,
		}))
		.sort(newestFirst)
		.slice(0, limit);
}

/** Not the synthetic parts OpenCode adds itself, nor reasoning or tools. */
function partsText(parts: unknown): string {
	if (!Array.isArray(parts)) return "";
	return parts
		.filter(
			(part): part is { text: string } =>
				isJsonObject(part) &&
				part["type"] === "text" &&
				typeof part["text"] === "string" &&
				part["synthetic"] !== true,
		)
		.map((part) => part.text)
		.join("\n");
}

export function opencodePreview(stdout: string): readonly PreviewLine[] {
	const value: unknown = JSON.parse(stdout);
	const messages =
		isJsonObject(value) && Array.isArray(value["messages"])
			? value["messages"]
			: [];
	const lines: PreviewLine[] = [];
	for (const message of messages) {
		if (!isJsonObject(message) || !isJsonObject(message["info"])) continue;
		const role = message["info"]["role"];
		const said = partsText(message["parts"]);
		if (said.trim().length === 0) continue;
		if (role === "user") lines.push({ role: "person", text: said });
		if (role === "assistant") lines.push({ role: "agent", text: said });
	}
	return previewed(lines);
}

/**
 * OpenCode keeps no record of which session a running TUI shows, so it is the
 * session of the pane's directory that was written last, taken only while an
 * OpenCode runs in the pane (`commands`: the pane's processes). Two OpenCode
 * terminals in one directory are told apart by nothing better.
 */
export function opencodePaneSession(
	commands: readonly string[],
	listed: readonly OpencodeListedSession[],
	cwd: string,
	where: string,
): SessionId {
	if (!commands.some((command) => /opencode/iu.test(command))) {
		throw new SessionNotResumable(
			`このターミナルのエージェントのペーン（${where}）に OpenCode のプロセスがありません。${ENDED_OR_NOT_YET}${processesLooked(commands)}`,
		);
	}
	const [newest] = opencodePastSessions(listed, cwd, [], 1);
	if (newest === undefined) {
		throw new SessionNotResumable(
			`このターミナルのエージェントの OpenCode（${where}）には、まだ ${cwd} のセッションがありません。OpenCode は最初のメッセージからセッションを書きます。`,
		);
	}
	return newest.id;
}

export async function opencodeCommand(
	at: ProfileOnMachine,
	cwd: string,
	args: readonly string[],
	what: string,
): Promise<string> {
	const { runtime } = at;
	const started = await profileRun(at.profile, runtime);
	const answer = await askMachine(
		runtime,
		what,
	)({
		argv: withSecretReader([at.profile.command, ...args], started.secrets),
		cwd,
		env: started.env,
		deadline: OperationDeadline.in(30_000),
		cancel: new CancellationToken(),
		limits: {
			stdoutBytes: 64 * 1024 * 1024,
			stderrBytes: STDERR_KEPT,
			overflow: {
				kind: "fail",
				failure: () => new Error(`${what}: it printed more than DevHub reads`),
			},
		},
	});
	mustAnswer(runtime, what, answer);
	return answer.stdout.toString("utf8");
}

/** The sessions of the project `cwd` is in. */
export async function listOpencode(
	at: ProfileOnMachine,
	cwd: string,
): Promise<ReturnType<typeof parseOpencodeListing>> {
	return parseOpencodeListing(
		await opencodeCommand(
			at,
			cwd,
			["session", "list", "--format", "json"],
			"opencode がセッションを一覧できませんでした",
		),
	);
}
