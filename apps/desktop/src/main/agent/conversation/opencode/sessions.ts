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

import { SessionNotResumable } from "../failures.js";
import type { PastSession, PreviewLine } from "../resume.js";

/** One session of `opencode session list --format json`. */
interface ListedSession {
	readonly id: string;
	readonly title: string;
	readonly updated: number | undefined;
	readonly directory: string | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * What `opencode session list --format json` printed, as sessions. The CLI
 * prints nothing at all for a project with none. Exported for its tests.
 */
export function parseOpencodeListing(stdout: string): readonly ListedSession[] {
	const text = stdout.trim();
	if (text.length === 0) return [];
	const value: unknown = JSON.parse(text);
	if (!Array.isArray(value)) {
		throw new Error("opencode session list did not print a list");
	}
	return value.flatMap((each): ListedSession[] => {
		if (!isRecord(each) || typeof each["id"] !== "string") return [];
		return [
			{
				id: each["id"],
				title: typeof each["title"] === "string" ? each["title"] : "",
				updated:
					typeof each["updated"] === "number" ? each["updated"] : undefined,
				directory:
					typeof each["directory"] === "string" ? each["directory"] : undefined,
			},
		];
	});
}

/** `path` is `root` or a folder under it. */
function within(root: string, path: string): boolean {
	const base = root.replace(/\/+$/u, "");
	return path === base || path.startsWith(`${base}/`);
}

/**
 * The listed sessions that ran in `cwd`, or in any of `roots` (a
 * repository's checkouts), newest first. OpenCode goes on with a session in
 * any directory it is started in, so every one is resumable here; which
 * checkout it ran in is said by `placeSessions`.
 */
export function opencodePastSessions(
	listed: readonly ListedSession[],
	cwd: string,
	roots: readonly string[],
	limit: number,
): readonly PastSession[] {
	return [...listed]
		.filter(
			(session) =>
				session.directory !== undefined &&
				[cwd, ...roots].some((root) => within(root, session.directory!)),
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
				isRecord(part) &&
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
		isRecord(value) && Array.isArray(value["messages"])
			? value["messages"]
			: [];
	const lines: PreviewLine[] = [];
	for (const message of messages) {
		if (!isRecord(message) || !isRecord(message["info"])) continue;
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
	listed: readonly ListedSession[],
	cwd: string,
	where: string,
): string {
	if (!commands.some((command) => /opencode/iu.test(command))) {
		throw new SessionNotResumable(
			`No process of this terminal Agent's pane (${where}) is OpenCode: it may have exited, or not have started yet. Processes looked at: ${commands.join(", ") || "none"}.`,
		);
	}
	const [newest] = opencodePastSessions(listed, cwd, [], 1);
	if (newest === undefined) {
		throw new SessionNotResumable(
			`The OpenCode of this terminal Agent (${where}) has no session in ${cwd} yet: OpenCode writes one from its first message.`,
		);
	}
	return newest.id;
}
