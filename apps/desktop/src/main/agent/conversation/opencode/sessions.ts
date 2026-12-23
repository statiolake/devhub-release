/**
 * OpenCode's sessions, as DevHub lists, previews and finds them — through
 * the CLI's own documented commands, never its storage:
 *
 * - `opencode session list --format json`: the sessions of the project the
 *   directory it runs in belongs to, each with its `directory`, newest first;
 * - `opencode export <session>`: one session's messages as JSON.
 *
 * Both were read from opencode 1.19.6 run without an account
 * (`fixtures/README.md`).
 */

import { whyFailed } from "../../../runtime/machineScript.js";
import { isJsonObject } from "../../../../model/jsonValue.js";
import type { SessionId } from "../../../../model/ids.js";
import { SessionNotResumable, SessionsUnreadable } from "../failures.js";
import {
	listedId,
	type PastSession,
	type PreviewLine,
	type SessionProfile,
	askMachine,
} from "../sessionReading.js";
import { isWithin } from "../../../../model/pathWithin.js";
import { stripSlashes } from "../../../../model/pathNames.js";
import type { Runtime } from "../../../runtime/runtime.js";
import { profileRun, withSecretReader } from "../../../secrets/secretLaunch.js";
import { OperationDeadline } from "../../../terminal/command.js";
import { CancellationToken } from "../../../terminal/ports.js";
import { machineNote } from "../../../../model/machineName.js";

/** One session of `opencode session list --format json`. */
interface OpencodeListedSession {
	readonly id: SessionId;
	readonly title: string;
	readonly updated: number | undefined;
	readonly directory: string | undefined;
}

/**
 * What `opencode session list --format json` printed, as sessions. The CLI
 * prints nothing at all for a project with none. Exported for its tests.
 */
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
 * The listed sessions that ran in `cwd`, or in any of `roots` (a
 * repository's checkouts), newest first. OpenCode goes on with a session in
 * any directory it is started in, so every one is resumable here; which
 * checkout it ran in is said by `placeSessions`.
 */
export function opencodePastSessions(
	listed: readonly OpencodeListedSession[],
	cwd: string,
	roots: readonly string[],
	limit: number,
): readonly PastSession[] {
	return [...listed]
		.filter(
			(session) =>
				session.directory !== undefined &&
				[cwd, ...roots].some((root) =>
					isWithin(session.directory!, stripSlashes(root)),
				),
		)
		.sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0))
		.slice(0, limit)
		.map((session) => ({
			id: session.id,
			title: session.title.length > 0 ? session.title : session.id,
			updatedAt: session.updated,
			cwd: session.directory,
			branch: undefined,
			resumableHere: true,
		}));
}

/**
 * The text of an exported message's parts: its `text` parts, not the
 * synthetic ones OpenCode adds itself, nor reasoning or tools.
 */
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

/** `opencode export`'s JSON, as its last `count` messages. Exported for its tests. */
export function opencodePreview(
	stdout: string,
	count: number,
): readonly PreviewLine[] {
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
	return lines.slice(-count);
}

/**
 * The session a terminal OpenCode is in. OpenCode keeps no record of which
 * session a running TUI shows, so it is the session of the pane's directory
 * that was written last, taken only while an OpenCode runs in the pane
 * (`commands`: the pane's processes). Two OpenCode terminals in one
 * directory are told apart by nothing better: the one written to last is
 * taken. Exported for its tests.
 */
export function opencodePaneSession(
	commands: readonly string[],
	listed: readonly OpencodeListedSession[],
	cwd: string,
	where: string,
): SessionId {
	if (!commands.some((command) => /opencode/iu.test(command))) {
		throw new SessionNotResumable(
			`このターミナルのエージェントのペーン（${where}）に OpenCode のプロセスがありません。終了したか、まだ始まっていないのかもしれません。調べたプロセス: ${commands.join(", ") || "なし"}。`,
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

/**
 * `opencode <args>` run in `cwd` with the profile's environment, as its
 * stdout: OpenCode's documented commands are how its sessions are read.
 */
export async function opencodeCommand(
	runtime: Runtime,
	profile: SessionProfile,
	cwd: string,
	args: readonly string[],
	what: string,
): Promise<string> {
	const started = await profileRun(profile, runtime);
	const answer = await askMachine(
		runtime,
		what,
	)({
		argv: withSecretReader([profile.command, ...args], started.secrets),
		cwd,
		env: started.env,
		deadline: OperationDeadline.in(30_000),
		cancel: new CancellationToken(),
		limits: {
			stdoutBytes: 64 * 1024 * 1024,
			stderrBytes: 64 * 1024,
			overflow: {
				kind: "fail",
				failure: () => new Error(`${what}: it printed more than DevHub reads`),
			},
		},
	});
	if (answer.code !== 0) {
		throw new SessionsUnreadable(
			`${what}${machineNote(runtime.names)}: ${whyFailed(answer)}`,
		);
	}
	return answer.stdout.toString("utf8");
}

/** The sessions of the project `cwd` is in (`opencode session list`). */
export async function listOpencode(
	runtime: Runtime,
	profile: SessionProfile,
	cwd: string,
): Promise<ReturnType<typeof parseOpencodeListing>> {
	return parseOpencodeListing(
		await opencodeCommand(
			runtime,
			profile,
			cwd,
			["session", "list", "--format", "json"],
			"opencode がセッションを一覧できませんでした",
		),
	);
}
