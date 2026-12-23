/**
 * What a PTY's program started and what runs in front of its terminal, by
 * the machine's own `ps` and `kill`: tmux knows only the pane's process.
 */

import { exitOf, machineScript, whyFailed } from "../runtime/machineScript.js";
import { programSaid } from "../../model/programSaid.js";
import { OperationDeadline } from "./command.js";
import { type CancellationToken, portFailure } from "./ports.js";
import {
	type TreeProcess,
	PROCESS_TREE_SCRIPT,
	treeProcesses,
	REAP_SCRIPT,
	treeLines,
	REAP_GRACE_TENTHS,
} from "./processTree.js";
import type { TmuxClient } from "./tmuxClient.js";
import { containerJobsArgv } from "./containerTerminal.js";

/** How long a listing waits for a container to say what runs in it. */
const CONTAINER_ANSWER_MS = 3_000;

/** What a terminal runs, as command lines. */
export interface TerminalJobs {
	/** In front of it. */
	readonly argv: string;
	/** A job Ctrl-Z stopped, when one waits there. */
	readonly stopped?: string;
}

export class MachineProcesses {
	constructor(
		private readonly client: TmuxClient,
		private readonly timeoutMs: number,
	) {}

	/** Every process under `roots`, read before they are ended. */
	async tree(
		roots: readonly number[],
		what: string,
		cancel: CancellationToken,
	): Promise<readonly TreeProcess[]> {
		const answer = await this.client.exec(
			machineScript(PROCESS_TREE_SCRIPT, roots.map(String), "devhub-tree"),
			cancel,
			OperationDeadline.in(this.timeoutMs),
		);
		const tree = treeProcesses(answer.stdout.toString("utf8"));
		// A `ps` that could not be read lists nothing, which would read as a
		// tree of nothing: its roots' own processes are there.
		if (answer.code !== 0 || tree.length === 0) {
			throw portFailure("failed", {
				technical: `DevHub could not read which processes ${what} started: ${programSaid(answer.stderr.toString("utf8")) || `ps listed none of them (${exitOf(answer)})`}`,
			});
		}
		return tree;
	}

	/**
	 * Stop what is still running of `tree` — each process by its pid and its
	 * start, so never one given a pid of it since (`REAP_SCRIPT`) — with a deadline of
	 * its own: the grace before SIGKILL is longer than a tmux command's. What
	 * survives is a failure that names it, never let go.
	 */
	async reap(
		tree: readonly TreeProcess[],
		cancel: CancellationToken,
	): Promise<void> {
		if (tree.length === 0) return;
		const answer = await this.client.exec(
			machineScript(REAP_SCRIPT, [treeLines(tree)], "devhub-reap"),
			cancel,
			OperationDeadline.in(REAP_GRACE_TENTHS * 100 + 5_000),
		);
		if (answer.code === 0) return;
		const left = whyFailed(answer);
		throw portFailure("failed", {
			reason: {
				message: `The Agent's session was closed, but not everything it started could be stopped: ${left}`,
				shown: `エージェントのセッションは閉じましたが、それが起動したプログラムのうち、止められなかったものがあります（${left}）。Task Manager で確認してください。`,
			},
		});
	}

	/**
	 * What each pane's terminal runs, by the pane's pid. In front: the leader
	 * of its foreground process group (`ssh prod`, not the shell under it), or,
	 * its leader gone (`curl … | bash`, the download done), the one of the
	 * group that started last (what that `bash` runs). Stopped: the leader of a
	 * job on the same terminal that Ctrl-Z stopped.
	 * Best effort: a `ps` that does not answer says nothing.
	 */
	async jobs(
		pids: readonly number[],
		cancel: CancellationToken,
		deadline: OperationDeadline,
	): Promise<Map<number, TerminalJobs>> {
		const found = new Map<number, TerminalJobs>();
		const ps = async (
			...args: readonly string[]
		): Promise<Map<number, string>> => {
			const answer = await this.client.exec(["ps", ...args], cancel, deadline);
			// A pid that has gone makes `ps` exit 1; the rest still holds.
			return new Map(
				answer.stdout
					.toString("utf8")
					.split("\n")
					.flatMap((line) => {
						const match = /^\s*(\d+)\s+(.+)$/u.exec(line);
						return match ? [[Number(match[1]), match[2].trim()] as const] : [];
					}),
			);
		};
		try {
			const all = await ps(
				...["-A", "-o", "pid=", "-o", "pgid=", "-o", "tpgid="],
				...["-o", "tty=", "-o", "stat="],
			);
			const newest = new Map<number, number>();
			const stoppedOn = new Map<string, number>();
			const panes: { pid: number; front: number; tty: string }[] = [];
			for (const [pid, fields] of all) {
				const [pgid, tpgid, tty = "", stat = ""] = fields.split(/\s+/u);
				const group = Number(pgid);
				newest.set(group, Math.max(pid, newest.get(group) ?? 0));
				if (stat.startsWith("T") && (group === pid || !stoppedOn.has(tty)))
					stoppedOn.set(tty, pid);
				if (pids.includes(pid) && Number(tpgid) > 0)
					panes.push({ pid, front: Number(tpgid), tty });
			}
			const jobs = panes.map(({ pid, front, tty }) => ({
				pid,
				front: all.has(front) ? front : newest.get(front),
				stopped: stoppedOn.get(tty),
			}));
			const asked = jobs.flatMap(({ front, stopped }) =>
				[front, stopped].filter((one) => one !== undefined),
			);
			if (asked.length === 0) return found;
			const lines = await ps(
				...["-ww", "-o", "pid=", "-o", "args=", "-p", asked.join(",")],
			);
			for (const { pid, front, stopped } of jobs) {
				const argv = lines.get(front ?? 0);
				const waiting = lines.get(stopped ?? 0);
				if (argv !== undefined)
					found.set(pid, {
						argv,
						...(waiting === undefined ? {} : { stopped: waiting }),
					});
			}
		} catch {
			// Best effort, as above.
		}
		return found;
	}

	/**
	 * What a container's terminal runs, in the container, by the command line
	 * in front of its pane (`containerJobsArgv`). Undefined: that
	 * is no container terminal's, or the container did not say; the launcher
	 * stands for it then.
	 */
	async containerJobs(
		line: string,
		cancel: CancellationToken,
	): Promise<TerminalJobs | undefined> {
		const argv = containerJobsArgv(line);
		if (argv === undefined) return undefined;
		try {
			const answer = await this.client.exec(
				argv,
				cancel,
				OperationDeadline.in(CONTAINER_ANSWER_MS),
			);
			const [front = "", stopped = ""] = answer.stdout
				.toString("utf8")
				.split("\n")
				.map((one) => one.trim());
			if (answer.code !== 0 || front === "") return undefined;
			return { argv: front, ...(stopped === "" ? {} : { stopped }) };
		} catch {
			// As `jobs`: one that does not answer says nothing.
			return undefined;
		}
	}

	/**
	 * Send `signal` (`INT`, `TERM`, …) to the process group in front of a
	 * pane's terminal: the leader `ps` names for the pane's own process
	 * (`tpgid`), never the shell's group when something else is in front.
	 */
	async signalForeground(
		panePid: number,
		signal: string,
		cancel: CancellationToken,
	): Promise<void> {
		if (!/^[A-Z]+$/u.test(signal) || !(panePid > 0))
			throw portFailure("failed");
		const deadline = OperationDeadline.in(this.timeoutMs);
		const run = (argv: readonly string[]) =>
			this.client.exec(argv, cancel, deadline);
		const ps = await run(["ps", "-o", "tpgid=", "-p", String(panePid)]);
		const group = Number(ps.stdout.toString("utf8").trim());
		if (ps.code !== 0 || !(group > 0))
			throw new Error(
				`the pane's process ${String(panePid)} has no terminal group in front`,
			);
		const kill = await run(["kill", "-s", signal, "--", `-${String(group)}`]);
		if (kill.code !== 0)
			throw new Error(
				`kill -s ${signal} -${String(group)}: ${programSaid(kill.stderr.toString("utf8"))}`,
			);
	}
}
