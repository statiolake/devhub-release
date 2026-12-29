/**
 * Which session the CLI of an Agent an earlier DevHub ran in a terminal is in,
 * read from the processes of its pane.
 */

import { isOneOf } from "../../../model/oneOf.js";
import { splitLines } from "../../../model/lineDiff.js";
import { type SessionNameKind } from "../../../model/agentProfile.js";
import {
	machineScript,
	statOf,
	EVERY_PROCESS_FUNCTION,
} from "../../runtime/machineScript.js";
import { CODEX_ROLLOUT_AWK } from "./codex/sessionFiles.js";
import type { SessionId } from "../../../model/ids.js";
import { codexPaneThread } from "./codex/rollout.js";
import type { Runtime } from "../../runtime/runtime.js";
import {
	askMachine,
	resumableKind,
	mustAnswer,
	type ProfileOnMachine,
} from "./sessionReading.js";
import { OperationDeadline } from "../../terminal/command.js";
import { CancellationToken } from "../../terminal/ports.js";
import { SessionsUnreadable, SessionNotResumable } from "./failures.js";
import { machinePrefix } from "../../../model/machineName.js";
import { joined } from "../../../model/japaneseSpacing.js";
import { opencodePaneSession, listOpencode } from "./opencode/sessions.js";
import { claudeConfigDirectory } from "./claude/sessions.js";
import {
	claudeProcess,
	claudeProcesses,
	claudeProcessSession,
} from "./claude/sessionFiles.js";
import { STDERR_KEPT } from "../../../model/programSaid.js";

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
const PANE_PROCESSES_SCRIPT = `${EVERY_PROCESS_FUNCTION}
pane=$1 kind=$2 dir=$3 files=\${4:-}
if command -v ps >/dev/null 2>&1; then
	table=$(every_process -o pid= -o ppid= -o comm=) || exit 70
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
mtime() { ${statOf(["mtime"], '"$1"')}; }
tree=$(printf '%s\\n' "$table" | awk -v root="$pane" '
{ cmd = $0; sub(/^[ \\t]*[0-9]+[ \\t]+[0-9]+[ \\t]*/, "", cmd); name[$1] = cmd; kids[$2] = kids[$2] " " $1 }
END { q[1] = root; n = 1; for (i = 1; i <= n; i++) { print q[i] " " name[q[i]]; m = split(kids[q[i]], c, " "); for (j = 1; j <= m; j++) q[++n] = c[j] } }
')
if [ "$kind" = claude ]; then
	printf '%s\\n' "$tree" | while read -r pid comm; do
		f="${claudeProcess("$dir", "$pid")}"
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

/** What a record of `PANE_PROCESSES_SCRIPT` is of. */
const RECORD_KINDS = ["claude", "codex", "proc", "note"] as const;

/** One record `PANE_PROCESSES_SCRIPT` printed. */
export interface PaneRecord {
	readonly kind: (typeof RECORD_KINDS)[number];
	/** Absent for a `note` about no one process. */
	readonly pid: number | undefined;
	/** Seconds since the epoch; a Codex rollout's only. */
	readonly mtimeSeconds: number | undefined;
	/** The file; a `proc`'s command, a `note`'s text. */
	readonly path: string;
	readonly line: string;
}

/** What `PANE_PROCESSES_SCRIPT` printed, as records. Exported for its tests. */
export function parsePaneRecords(text: string): readonly PaneRecord[] {
	const lines = splitLines(text);
	if (lines.length % 2 !== 0) {
		throw new Error(
			"the listing of a pane's processes ended between a record's two lines",
		);
	}
	const records: PaneRecord[] = [];
	for (let i = 0; i < lines.length; i += 2) {
		const [kind, pid, mtime, ...path] = lines[i]!.split("\t");
		if (
			!isOneOf(RECORD_KINDS, kind) ||
			!(/^\d+$/.test(pid ?? "") || (kind === "note" && pid === ""))
		) {
			throw new Error(
				`the listing of a pane's processes has a record DevHub did not ask for: ${JSON.stringify(lines[i])}`,
			);
		}
		records.push({
			kind,
			pid: pid === "" ? undefined : Number(pid),
			mtimeSeconds:
				mtime === undefined || mtime === "" ? undefined : Number(mtime),
			path: path.join("\t"),
			line: lines[i + 1]!,
		});
	}
	return records;
}

/** How a process's open files are read: as the machine offers, or by `lsof` always. */
type OpenFilesBy = "auto" | "lsof";

/** Ask the machine what the processes of pane `panePid` hold of `kind`'s sessions. */
async function paneRecords(
	runtime: Runtime,
	kind: SessionNameKind,
	panePid: number,
	directory: string,
	files: OpenFilesBy = "auto",
): Promise<readonly PaneRecord[]> {
	const what = `DevHub はターミナルのエージェントのペーン（pid ${String(panePid)}）のプロセスを読めませんでした`;
	const answer = await askMachine(
		runtime,
		what,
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
			stderrBytes: STDERR_KEPT,
			overflow: {
				kind: "fail",
				failure: () =>
					new Error(
						`the processes of pane ${String(panePid)} held more than DevHub will read`,
					),
			},
		},
	});
	mustAnswer(runtime, what, answer);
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
	at: ProfileOnMachine,
	panePid: number,
	files: OpenFilesBy = "auto",
	directory?: string,
): Promise<SessionId> {
	const { runtime } = at;
	const pane = `${joined(machinePrefix(runtime.names), "ペーン")}（pid ${String(panePid)}）`;
	const kind = resumableKind(at.profile.kind);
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
			await listOpencode(at, cwd),
			cwd,
			pane,
		);
	}
	if (kind === "claude") {
		const sessions = claudeProcesses(
			await claudeConfigDirectory(runtime, at.profile),
		);
		const [outermost] = await paneRecords(runtime, "claude", panePid, sessions);
		if (outermost === undefined) {
			throw new SessionNotResumable(
				`このターミナルのエージェントがどの Claude セッションにいるか分かりません。${pane}のどのプロセスにも、${sessions} に Claude の記録がありません。Claude はターミナルで動いている間その記録（<pid>.json）を残します。ペーンで Claude がもう動いていないか、記録を残さない古いバージョンだと、記録はありません。`,
			);
		}
		const session = claudeProcessSession(outermost.line);
		if (session === undefined)
			throw new SessionsUnreadable(
				`Claude の記録 ${machinePrefix(runtime.names)}${outermost.path} は JSON オブジェクトで始まっていないか、sessionId がありません`,
			);
		return session;
	}
	return codexPaneThread(
		await paneRecords(runtime, "codex", panePid, "", files),
		pane,
	);
}
