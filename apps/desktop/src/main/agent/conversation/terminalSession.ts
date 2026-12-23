/**
 * Which session the CLI of an Agent an earlier DevHub ran in a terminal is in,
 * read from the processes of its pane.
 */

import { machineScript, whyFailed } from "../../runtime/machineScript.js";
import { isJsonObject } from "../../../model/jsonValue.js";
import { CODEX_ROLLOUT_AWK } from "./codex/sessionFiles.js";
import { isSessionId, type SessionId } from "../../../model/ids.js";
import { rolloutThread } from "./codex/sessionFiles.js";
import type { Runtime } from "../../runtime/runtime.js";
import {
	type ResumableKind,
	askMachine,
	type SessionProfile,
	resumableKind,
} from "./sessionReading.js";
import { OperationDeadline } from "../../terminal/command.js";
import { CancellationToken } from "../../terminal/ports.js";
import { SessionsUnreadable, SessionNotResumable } from "./failures.js";
import { machinePrefix } from "../../../model/machineName.js";
import { joined } from "../../../model/japaneseSpacing.js";
import { opencodePaneSession, listOpencode } from "./opencode/sessions.js";
import { claudeConfigDirectory } from "./claude/sessions.js";

/**
 * The processes of the pane such a CLI runs in — the pane's own (`$1`) and every
 * one under it, outermost first — and what each holds of its CLI's session:
 *
 * - `claude`: the record Claude keeps of each running process,
 *   `$3/<pid>.json` (`$3` is `<config>/sessions`), which names the session
 *   the process is in and follows `/clear` and `/resume` inside it;
 * - `codex`: each Codex rollout (`rollout-*.jsonl`) the process holds open —
 *   the threads it is writing — with its modification time and first line
 *   (`session_meta`: the thread's id and what started it). Every process
 *   looked at is a `proc` record too (its command), and what could not be
 *   looked at a `note`, so that a pane with no thread says what was there;
 * - `opencode`: only the `proc` records, for `opencodePaneSession`.
 *
 * Each record is a header line — kind, pid, modification time, path (a
 * `proc`'s command, a `note`'s text), by tabs — and the file's first line
 * (empty for a `proc` or a `note`). The process tree is `ps` where there is
 * one and `/proc` where not (a slim container); open files are
 * `/proc/<pid>/fd` or else `lsof` (macOS; `$4` = `lsof` takes that way where
 * there is `/proc` too, for its tests).
 *
 * `lsof` is asked once for every process of the pane: one call is a fraction
 * of a second where one per process — Codex runs MCP servers and commands
 * under it — could take long enough on a busy Mac to run past the deadline.
 * It exits non-zero when one of them has gone (or is a zombie) by the time it
 * looks, which is a `note`, not a failure: the rest it listed still stand. A
 * descriptor or a process that goes away while it is read is gone, too.
 */
const PANE_PROCESSES_SCRIPT = `pane=$1 kind=$2 dir=$3 files=\${4:-}
if command -v ps >/dev/null 2>&1; then
	table=$(ps -A -o pid= -o ppid= -o comm=) || exit 70
elif [ -d /proc/self ]; then
	table=$(for s in /proc/[0-9]*/stat; do sed -n 's/^\\([0-9]*\\) (\\(.*\\)) [A-Za-z] \\([0-9]*\\) .*/\\1 \\3 \\2/p' "$s" 2>/dev/null; done)
else
	echo "there is neither ps nor /proc to find the processes under pane $pane" >&2
	exit 69
fi
if [ "$kind" = codex ] && [ ! -d /proc/self/fd ] && ! command -v lsof >/dev/null 2>&1; then
	echo "there is neither /proc nor lsof to find the files Codex holds open" >&2
	exit 69
fi
mtime() { stat -c %Y "$1" 2>/dev/null || stat -f %m "$1"; }
tree=$(printf '%s\\n' "$table" | awk -v root="$pane" '
{ cmd = $0; sub(/^[ \\t]*[0-9]+[ \\t]+[0-9]+[ \\t]*/, "", cmd); name[$1] = cmd; kids[$2] = kids[$2] " " $1 }
END { q[1] = root; n = 1; for (i = 1; i <= n; i++) { print q[i] " " name[q[i]]; m = split(kids[q[i]], c, " "); for (j = 1; j <= m; j++) q[++n] = c[j] } }
')
if [ "$kind" = claude ]; then
	printf '%s\\n' "$tree" | while read -r pid comm; do
		f="$dir/$pid.json"
		[ -f "$f" ] || continue
		printf 'claude\\t%s\\t\\t%s\\n' "$pid" "$f"
		tr -d '\\n' <"$f"
		echo
	done
	exit 0
fi
printf '%s\\n' "$tree" | while read -r pid comm; do
	printf 'proc\\t%s\\t\\t%s\\n\\n' "$pid" "$comm"
done
[ "$kind" = opencode ] && exit 0
rollouts() { awk -v p="$1" '/${CODEX_ROLLOUT_AWK}/ { print p "\\t" $0 }'; }
if [ -d /proc/self/fd ] && [ "$files" != lsof ]; then
	open=$(printf '%s\\n' "$tree" | while read -r pid comm; do
		for fd in /proc/"$pid"/fd/*; do readlink "$fd" 2>/dev/null; done | rollouts "$pid"
	done)
else
	pids=$(printf '%s\\n' "$tree" | awk '{ printf "%s%s", (NR > 1 ? "," : ""), $1 }')
	listed=$(lsof -n -P -Fn -p "$pids" 2>/dev/null)
	status=$?
	open=$(printf '%s\\n' "$listed" | awk '/^p/ { p = substr($0, 2); next } /^n/ && p != "" { f = substr($0, 2); if (f ~ /${CODEX_ROLLOUT_AWK}/) print p "\\t" f }')
	[ "$status" -eq 0 ] || printf 'note\\t\\t\\tlsof exited %s listing the files of processes %s\\n\\n' "$status" "$pids"
fi
printf '%s\\n' "$open" | sort -u | while IFS='\t' read -r pid f; do
	[ -n "$f" ] && [ -f "$f" ] || continue
	printf 'codex\\t%s\\t%s\\t%s\\n' "$pid" "$(mtime "$f")" "$f"
	head -n 1 "$f" | head -c 1048576 | tr -d '\\n'
	echo
done
`;

/** One record `PANE_PROCESSES_SCRIPT` printed. */
interface PaneRecord {
	readonly kind: "claude" | "codex" | "proc" | "note";
	/** Absent for a `note` about no one process. */
	readonly pid: number | undefined;
	/** Seconds since the epoch; a Codex rollout's only. */
	readonly mtime: number | undefined;
	/** The file; a `proc`'s command, a `note`'s text. */
	readonly path: string;
	readonly line: string;
}

/** What `PANE_PROCESSES_SCRIPT` printed, as records. Exported for its tests. */
export function parsePaneRecords(text: string): readonly PaneRecord[] {
	const lines = text.split("\n");
	if (lines.at(-1) === "") lines.pop();
	if (lines.length % 2 !== 0) {
		throw new Error(
			"the listing of a pane's processes ended between a record's two lines",
		);
	}
	const records: PaneRecord[] = [];
	for (let i = 0; i < lines.length; i += 2) {
		const [kind, pid, mtime, ...path] = lines[i]!.split("\t");
		if (
			(kind !== "claude" &&
				kind !== "codex" &&
				kind !== "proc" &&
				kind !== "note") ||
			!(/^\d+$/.test(pid ?? "") || (kind === "note" && pid === ""))
		) {
			throw new Error(
				`the listing of a pane's processes has a record DevHub did not ask for: ${JSON.stringify(lines[i])}`,
			);
		}
		records.push({
			kind,
			pid: pid === "" ? undefined : Number(pid),
			mtime: mtime === undefined || mtime === "" ? undefined : Number(mtime),
			path: path.join("\t"),
			line: lines[i + 1]!,
		});
	}
	return records;
}

/** Ask the machine what the processes of pane `panePid` hold of `kind`'s sessions. */
async function paneRecords(
	runtime: Runtime,
	kind: ResumableKind,
	panePid: number,
	directory: string,
	files: "auto" | "lsof" = "auto",
): Promise<readonly PaneRecord[]> {
	const answer = await askMachine(
		runtime,
		`DevHub はターミナルのエージェントのペーン（pid ${String(panePid)}）のプロセスを読めませんでした`,
	)({
		argv: machineScript(PANE_PROCESSES_SCRIPT, [
			String(panePid),
			kind,
			directory,
			files === "lsof" ? "lsof" : "",
		]),
		deadline: OperationDeadline.in(15_000),
		cancel: new CancellationToken(),
		limits: {
			stdoutBytes: 16 * 1024 * 1024,
			stderrBytes: 16 * 1024,
			overflow: {
				kind: "fail",
				failure: () =>
					new Error(
						`the processes of pane ${String(panePid)} held more than DevHub will read`,
					),
			},
		},
	});
	if (answer.code !== 0) {
		throw new SessionsUnreadable(
			`${joined("DevHub は", machinePrefix(runtime.names), "ターミナルの")}エージェントのペーン（pid ${String(panePid)}）のプロセスを読めませんでした: ${whyFailed(answer)}`,
		);
	}
	return parsePaneRecords(answer.stdout.toString("utf8"));
}

/**
 * The session the CLI of an Agent an earlier DevHub ran in a terminal is in,
 * for its conversation to go on with (`takeOver`, `terminalMoves.ts`), found
 * from the Agent's own processes — the pane's (`panePid`) and those
 * under it — so another terminal of the same CLI in the same directory is
 * never taken for it.
 *
 * Claude: the record Claude keeps of its running process,
 * `<config>/sessions/<pid>.json`, whose `sessionId` follows the session the
 * TUI is in — `/clear`, `/resume`, and a session it goes on in after a
 * compaction; the outermost Claude under the pane is the Agent's (one it runs
 * is under it). It is the one source: Claude's own word, read where Claude
 * keeps it. A pane none of whose processes has one — no Claude running in it,
 * or a Claude too old to keep the record — is refused, saying where DevHub
 * looked.
 *
 * Codex: the thread whose rollout the Agent's Codex holds open (its file
 * descriptor: Codex's own word, not a guess from times or directories) —
 * `codexPaneThread` says which when it holds several. Refused, saying what
 * was in the pane, when it holds none: it writes a thread from its first turn.
 *
 * Nothing of it is kept: each ask looks again, so a thread that was not open
 * yet a moment ago is found the next time.
 *
 * OpenCode: the session of the Agent's directory (`directory`) written last,
 * while an OpenCode runs in the pane (`opencodePaneSession`): OpenCode keeps
 * no record of which session a running TUI is in.
 *
 * `files` = `lsof` reads open files with `lsof` (as on macOS) where there is
 * `/proc` too; for its tests.
 */
export async function terminalSession(
	runtime: Runtime,
	profile: SessionProfile,
	panePid: number,
	files: "auto" | "lsof" = "auto",
	directory?: string,
): Promise<SessionId> {
	const kind = resumableKind(profile.kind);
	if (kind === "opencode") {
		if (directory === undefined) {
			throw new Error(
				"an OpenCode terminal's session is told by its directory",
			);
		}
		const records = await paneRecords(runtime, "opencode", panePid, "", files);
		const cwd = await runtime.realpath(directory);
		return opencodePaneSession(
			records
				.filter((record) => record.kind === "proc")
				.map((record) => record.path),
			await listOpencode(runtime, profile, cwd),
			cwd,
			`${joined(machinePrefix(runtime.names), "ペーン")} pid ${String(panePid)}`,
		);
	}
	if (kind === "claude") {
		const sessions = `${await claudeConfigDirectory(runtime, profile)}/sessions`;
		const [outermost] = await paneRecords(runtime, "claude", panePid, sessions);
		if (outermost === undefined) {
			throw new SessionNotResumable(
				`このターミナルのエージェントがどの Claude セッションにいるか分かりません。${joined(machinePrefix(runtime.names), "ペーン")}（pid ${String(panePid)}）のどのプロセスにも、${sessions} に Claude の記録がありません。Claude はターミナルで動いている間その記録（<pid>.json）を残します。ペーンで Claude がもう動いていないか、記録を残さない古いバージョンだと、記録はありません。`,
			);
		}
		return claudeProcessSession(outermost, runtime);
	}
	return codexPaneThread(
		await paneRecords(runtime, "codex", panePid, "", files),
		`${joined(machinePrefix(runtime.names), "ペーン")} pid ${String(panePid)}`,
	);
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
	return (
		typeof source === "object" &&
		source !== null &&
		Object.keys(source).some(subagent)
	);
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
				: "ペーンに Codex のプロセスがありません。終了したか、まだ始まっていないのかもしれません。",
			`調べたプロセス: ${processes.join(", ") || "なし"}。`,
			passed.length > 0
				? `開いているが選ばなかったロールアウト: ${passed.join("; ")}。`
				: "",
			notes.length > 0 ? `${notes.join("; ")}。` : "",
		]
			.filter((part) => part !== "")
			.join(" "),
	);
}

/** A rollout's first line's thread and source, when it is a `session_meta` naming one. */
function sessionMeta(
	line: string,
): { readonly id: SessionId; readonly source: unknown } | undefined {
	let value: unknown;
	try {
		value = JSON.parse(line);
	} catch {
		return undefined;
	}
	if (typeof value !== "object" || value === null) return undefined;
	const meta = value as Record<string, unknown>;
	const payload = meta["payload"] as Record<string, unknown> | undefined;
	const id = payload?.["id"];
	if (meta["type"] !== "session_meta" || typeof id !== "string")
		return undefined;
	return isSessionId(id) ? { id, source: payload?.["source"] } : undefined;
}

/** The `sessionId` of Claude's record of one of its processes. */
function claudeProcessSession(record: PaneRecord, runtime: Runtime): SessionId {
	const session = jsonObject(record, runtime)["sessionId"];
	if (typeof session !== "string" || !isSessionId(session)) {
		throw new SessionsUnreadable(
			`Claude の記録 ${machinePrefix(runtime.names)}${record.path} に sessionId がありません`,
		);
	}
	return session;
}

/** A record's first line, which the CLI writes as one JSON object. */
function jsonObject(
	record: PaneRecord,
	runtime: Runtime,
): Record<string, unknown> {
	try {
		const value: unknown = JSON.parse(record.line);
		if (isJsonObject(value)) return value as Record<string, unknown>;
	} catch {
		// Said below, with the file it is in.
	}
	throw new SessionsUnreadable(
		`${machinePrefix(runtime.names)}${record.path} が JSON オブジェクトで始まっていません`,
	);
}
