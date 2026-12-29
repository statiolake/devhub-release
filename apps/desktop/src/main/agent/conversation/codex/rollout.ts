/**
 * What the lines of a rollout say (`sessionFiles.ts` says where it is): the
 * first, `session_meta`, whose thread it is and what started it; the
 * `event_msg` ones, what was said in it.
 */

import { jsonIn } from "../../../../model/jsonValue.js";
import { isRecord } from "../../../../model/record.js";
import type { PreviewLine } from "../../../../model/pastSession.js";
import { isSessionId, type SessionId } from "../../../../model/ids.js";
import {
	SessionNotResumable,
	ENDED_OR_NOT_YET,
	processesLooked,
} from "../failures.js";
import { previewed, tailRecords } from "../sessionReading.js";
import type { PaneRecord } from "../terminalSession.js";
import { rolloutThread } from "./sessionFiles.js";

/** A Codex rollout's end, as its last messages. Exported for its tests. */
export function codexPreview(text: string): readonly PreviewLine[] {
	const lines: PreviewLine[] = [];
	for (const record of tailRecords(text)) {
		if (record["type"] !== "event_msg") continue;
		const payload = record["payload"] as
			| { type?: unknown; message?: unknown }
			| undefined;
		if (typeof payload?.message !== "string") continue;
		if (payload.type === "user_message")
			lines.push({ role: "person", text: payload.message });
		if (payload.type === "agent_message")
			lines.push({ role: "agent", text: payload.message });
	}
	return previewed(lines);
}

/** A rollout's first line's thread and source, when it is a `session_meta` naming one. */
function sessionMeta(
	line: string,
): { readonly id: SessionId; readonly source: unknown } | undefined {
	const value = jsonIn(line);
	if (!isRecord(value)) return undefined;
	const meta = value as Record<string, unknown>;
	const payload = meta["payload"] as Record<string, unknown> | undefined;
	const id = payload?.["id"];
	if (meta["type"] !== "session_meta" || typeof id !== "string")
		return undefined;
	return isSessionId(id) ? { id, source: payload?.["source"] } : undefined;
}

/**
 * Whether a `session_meta.source` is a subagent's — a thread Codex spawned
 * under the one the person is in (`thread_spawn`, a review, a compaction, a
 * memory consolidation). Spelled `subagent` in the rollouts Codex writes and
 * `subAgent` on the wire; either, as a key or a kind's name.
 */
function isSubagentSource(source: unknown): boolean {
	const subagent = (name: string) =>
		name.replace(/[_-]/g, "").toLowerCase().startsWith("subagent");
	if (typeof source === "string") return subagent(source);
	return isRecord(source) && Object.keys(source).some(subagent);
}

/**
 * The thread the Codex of a pane is in, from what its processes hold open
 * (`PANE_PROCESSES_SCRIPT`'s `codex` records); `where` names the pane in what
 * is said when there is none. Exported for its tests.
 *
 * Any thread but a subagent's: its rollout's `session_meta.source` is the
 * one that started it, so a thread begun in a GUI Agent (`vscode`,
 * `appServer`), in the Codex app or by `codex exec` and resumed in the TUI is
 * the TUI's as much as one it began itself (`cli`). Of several, the one
 * written last (a thread switched to with `/new` or `/resume` counts from its
 * first turn). A rollout whose first line cannot be read — Codex is writing
 * it this moment, or it is longer than DevHub reads — is still the thread its
 * file's name says, taken only when no other is readable.
 */
export function codexPaneThread(
	records: readonly PaneRecord[],
	where: string,
): SessionId {
	const readable: { id: SessionId; mtime: number }[] = [];
	const unread: { id: SessionId; mtime: number }[] = [];
	const passed: string[] = [];
	for (const record of records) {
		if (record.kind !== "codex") continue;
		const named = rolloutThread(record.path);
		const mtime = record.mtime ?? 0;
		const payload = sessionMeta(record.line);
		if (payload === undefined) {
			if (named !== undefined) unread.push({ id: named, mtime });
			passed.push(`${record.path} (最初の行が session_meta ではない)`);
			continue;
		}
		if (isSubagentSource(payload.source)) {
			passed.push(`${record.path} (サブエージェントのもの)`);
			continue;
		}
		readable.push({ id: payload.id, mtime });
	}
	const newest = (threads: readonly { id: SessionId; mtime: number }[]) =>
		threads.reduce<(typeof threads)[number] | undefined>(
			(best, thread) =>
				best === undefined || thread.mtime > best.mtime ? thread : best,
			undefined,
		);
	const found = newest(readable) ?? newest(unread);
	if (found !== undefined) return found.id;
	const processes = records
		.filter((record) => record.kind === "proc")
		.map((record) => `${record.path || "?"} (${String(record.pid)})`);
	const notes = records
		.filter((record) => record.kind === "note")
		.map((record) => record.path);
	const codexRuns = processes.some((each) => /codex/i.test(each));
	throw new SessionNotResumable(
		[
			`このターミナルのエージェントの Codex（${where}）は、まだスレッドを開いていません。Codex は最初のターンからスレッドを書きます。`,
			codexRuns
				? ""
				: `ペーンに Codex のプロセスがありません。${ENDED_OR_NOT_YET}`,
			processesLooked(processes),
			passed.length > 0
				? `開いているが選ばなかったロールアウト: ${passed.join("; ")}。`
				: "",
			notes.length > 0 ? `${notes.join("; ")}。` : "",
		]
			.filter((part) => part !== "")
			.join(" "),
	);
}
