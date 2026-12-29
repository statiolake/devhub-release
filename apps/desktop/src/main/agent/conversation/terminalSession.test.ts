/**
 * The session the CLI in a pane is in: the script runs for real, against the
 * processes of a real one.
 */

import { until } from "../../../model/waiting.testKit.js";
import { drawnAs } from "./conversation.testKit.js";
import { needs } from "../../../model/needs.testKit.js";
import { describe, beforeEach, afterEach, it, expect } from "vitest";
import { type ChildProcess, spawn, execFile } from "node:child_process";
import {
	mkdtemp,
	rm,
	readFile,
	writeFile,
	chmod,
	mkdir,
	readdir,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { terminalSession, parsePaneRecords } from "./terminalSession.js";
import { codexPaneThread } from "./codex/rollout.js";
import { fakeRuntime, CLAUDE, CODEX } from "./sessions.testKit.js";
import { SessionNotResumable } from "./failures.js";
import { Refusal } from "../../../model/refusal.js";
import type { Runtime } from "../../runtime/runtime.js";
import { existsSync } from "node:fs";

describe("the session of a terminal Agent", () => {
	let dir: string;
	const panes: ChildProcess[] = [];
	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), "devhub-terminal-session-"));
	});
	afterEach(async () => {
		for (const pane of panes.splice(0)) pane.kill("SIGKILL");
		await rm(dir, { recursive: true, force: true });
	});

	/**
	 * A pane running `command` under a shell that does not exec it, as a
	 * profile's wrapper would: the CLI is a child of the pane's process, not
	 * the process itself. Ready once the command has touched `ready`.
	 */
	async function pane(command: string): Promise<number> {
		const ready = join(dir, `ready-${String(panes.length)}`);
		const child = spawn("/bin/sh", ["-c", `${command}; :`], {
			env: { ...process.env, READY: ready },
			stdio: "ignore",
		});
		panes.push(child);
		await until("the command is running", () => existsSync(ready));
		return child.pid!;
	}

	/** Until process `pid` runs `command`. */
	const commandIs = (pid: number, command: string) =>
		until(`process ${String(pid)} runs ${command}`, async () => {
			const name = await new Promise<string>((resolve) =>
				execFile("ps", ["-o", "comm=", "-p", String(pid)], (_, out) =>
					resolve(String(out).trim()),
				),
			);
			return name.split("/").pop() === command;
		});

	/** Until a process under `pid` has exited and is not reaped. */
	const zombieUnder = (pid: number) =>
		until(`a process under ${String(pid)} is a zombie`, async () => {
			const table = await new Promise<string>((resolve) =>
				execFile(
					"ps",
					["-A", "-o", "pid=", "-o", "ppid=", "-o", "stat="],
					(_, out) => resolve(String(out)),
				),
			);
			const rows = table
				.split("\n")
				.map((row) => row.trim().split(/\s+/))
				.filter((row) => row.length === 3)
				.map(([each, parent, stat]) => ({
					pid: Number(each),
					ppid: Number(parent),
					stat: stat!,
				}));
			const under = new Set([pid]);
			for (let grew = true; grew; ) {
				grew = false;
				for (const row of rows) {
					if (under.has(row.ppid) && !under.has(row.pid)) {
						under.add(row.pid);
						grew = true;
					}
				}
			}
			return rows.some((row) => under.has(row.pid) && row.stat.startsWith("Z"));
		});

	/**
	 * A fake `claude` that keeps Claude's record of its process the way
	 * 2.1.282 does: `<config>/sessions/<its pid>.json`, naming its session.
	 */
	async function fakeClaude(session: string): Promise<string> {
		const script = join(dir, `claude-${session}`);
		await writeFile(
			script,
			`#!/bin/sh
mkdir -p "$CLAUDE_CONFIG_DIR/sessions"
printf '{"pid":%s,"sessionId":"%s","cwd":"/w","kind":"interactive"}' $$ "${session}" >"$CLAUDE_CONFIG_DIR/sessions/$$.json"
: >"$READY"
exec sleep 30
`,
		);
		await chmod(script, 0o755);
		return `CLAUDE_CONFIG_DIR='${join(dir, ".claude")}' '${script}'`;
	}

	/**
	 * A fake `codex` that holds its rollouts open as the TUI does while it
	 * writes a thread: one of the thread it is in — begun by its terminal
	 * mode (`source: cli`) unless `source` says otherwise, its first line
	 * `firstLine` when that is given (one Codex is writing this moment) — and,
	 * when asked, a subagent's beside it. `zombie` leaves a child under it
	 * that has exited and nobody reaps, as a command Codex ran can be for a
	 * moment.
	 */
	async function fakeCodex(
		thread: string,
		subagent?: string,
		options: {
			readonly source?: unknown;
			readonly firstLine?: string;
			readonly zombie?: boolean;
		} = {},
	): Promise<string> {
		const day = join(dir, ".codex", "sessions", "2026", "09", "26");
		await mkdir(day, { recursive: true });
		const rollout = (id: string, source: unknown, line?: string) => {
			const path = join(day, `rollout-2026-09-26T10-00-00-${id}.jsonl`);
			return writeFile(
				path,
				line ??
					`${JSON.stringify({ type: "session_meta", payload: { id, source, cwd: "/w" } })}\n`,
			).then(() => path);
		};
		const main = await rollout(
			thread,
			options.source ?? "cli",
			options.firstLine,
		);
		const side =
			subagent === undefined
				? undefined
				: await rollout(subagent, { subagent: { thread_spawn: {} } });
		const script = join(dir, `codex-${thread}`);
		await writeFile(
			script,
			`#!/bin/sh
exec 3<'${main}'
${side === undefined ? "" : `exec 4<'${side}'`}
: >"$READY"
${options.zombie === true ? `exec perl -e 'fork or exit 0; sleep 30'` : "exec sleep 30"}
`,
		);
		await chmod(script, 0o755);
		return `'${script}'`;
	}

	it("is Claude's record of the process under the Agent's pane, each pane its own", async () => {
		const first = await pane(await fakeClaude("s-first"));
		const second = await pane(await fakeClaude("s-second"));
		expect(
			await terminalSession(
				{ runtime: fakeRuntime(dir), profile: CLAUDE },
				first,
			),
		).toBe("s-first");
		expect(
			await terminalSession(
				{ runtime: fakeRuntime(dir), profile: CLAUDE },
				second,
			),
		).toBe("s-second");
	});

	// A case seen in use: Claude went on in a new session (after a compaction)
	// without a SessionStart, so what a hook last wrote down — DevHub gave
	// terminal Claudes one until it was taken out, and its file is still in
	// their directories — named the session before. Claude's record followed;
	// it is the one source, and a file beside it is not read.
	it("follows Claude's record when the session changes under a running Claude, whatever an old hook's file says", async () => {
		const running = await pane(await fakeClaude("s-before"));
		const agent = join(dir, "agent");
		await mkdir(agent, { recursive: true });
		await writeFile(
			join(agent, "claude-session"),
			JSON.stringify({ session_id: "s-before", source: "startup" }),
		);
		const sessions = join(dir, ".claude", "sessions");
		const [record] = await readdir(sessions);
		const kept = JSON.parse(
			await readFile(join(sessions, record!), "utf8"),
		) as Record<string, unknown>;
		await writeFile(
			join(sessions, record!),
			JSON.stringify({ ...kept, sessionId: "s-continued" }),
		);
		expect(
			await terminalSession(
				{ runtime: fakeRuntime(dir), profile: CLAUDE },
				running,
			),
		).toBe("s-continued");
	});

	it("is refused, saying where DevHub looked and why there may be nothing, when no process of the pane has Claude's record", async () => {
		const quiet = await pane(': >"$READY"; exec sleep 30');
		const refusal = terminalSession(
			{ runtime: fakeRuntime(dir), profile: CLAUDE },
			quiet,
		);
		await expect(refusal).rejects.toBeInstanceOf(SessionNotResumable);
		await expect(refusal).rejects.toThrow(
			/ペーン（pid \d+）のどのプロセスにも、.*sessions に Claude の記録がありません。.*ペーンで Claude がもう動いていないか、記録を残さない古いバージョンだと/u,
		);
	});

	it("says it could not read the pane's processes, as its own failure, when the machine does not answer", async () => {
		const runtime = {
			...fakeRuntime(dir),
			exec: () => Promise.reject(new Refusal("terminal runtime timed out")),
		} as Runtime;
		expect(
			await drawnAs(terminalSession({ runtime, profile: CLAUDE }, 1)),
		).toMatchObject({
			code: "sessions_unreadable",
			detail: expect.stringContaining(
				"DevHub はターミナルのエージェントのペーン（pid 1）のプロセスを読めませんでした: terminal runtime timed out",
			) as string,
		});
	});

	it("says Claude's record is not what DevHub reads, as its own failure, when it names no session", async () => {
		const sessions = join(dir, ".claude", "sessions");
		const running = await pane(
			`mkdir -p '${sessions}'; printf '{"pid":%s}' $$ >'${sessions}'/$$.json; : >"$READY"; exec sleep 30`,
		);
		expect(
			await drawnAs(
				terminalSession(
					{ runtime: fakeRuntime(dir), profile: CLAUDE },
					running,
				),
			),
		).toMatchObject({
			code: "sessions_unreadable",
			detail: expect.stringMatching(/sessionId がありません$/) as string,
		});
	});

	it("is the Codex thread the Agent's process holds open, each pane its own, never a subagent's", async () => {
		const first = await pane(await fakeCodex("t-first", "t-helper"));
		const second = await pane(await fakeCodex("t-second"));
		expect(
			await terminalSession(
				{ runtime: fakeRuntime(dir), profile: CODEX },
				first,
			),
		).toBe("t-first");
		expect(
			await terminalSession(
				{ runtime: fakeRuntime(dir), profile: CODEX },
				second,
			),
		).toBe("t-second");
	});

	it("is refused when the Agent's Codex holds no thread open yet", async () => {
		const quiet = await pane(': >"$READY"; exec sleep 30');
		await expect(
			terminalSession({ runtime: fakeRuntime(dir), profile: CODEX }, quiet),
		).rejects.toThrow(/まだスレッドを開いていません/);
	});

	/** Where the pane's processes are asked with it: not PATH's. */
	const lacksLsof =
		existsSync("/usr/bin/lsof") || existsSync("/usr/sbin/lsof")
			? undefined
			: "There is no lsof in /usr/bin or /usr/sbin: `apt-get install lsof`.";

	// macOS has no /proc: the files Codex holds open are lsof's word, asked
	// once for every process of the pane.
	it(
		"is the thread the Agent's Codex holds open as lsof lists it, as on macOS",
		needs(lacksLsof),
		async () => {
			const first = await pane(await fakeCodex("t-first", "t-helper"));
			const second = await pane(await fakeCodex("t-second"));
			expect(
				await terminalSession(
					{ runtime: fakeRuntime(dir), profile: CODEX },
					first,
					"lsof",
				),
			).toBe("t-first");
			expect(
				await terminalSession(
					{ runtime: fakeRuntime(dir), profile: CODEX },
					second,
					"lsof",
				),
			).toBe("t-second");
		},
	);

	// It used to be that lsof failing on any one process still there — a
	// command Codex ran that had exited and was not yet reaped — failed the
	// whole ask, though Codex's own process held the thread open.
	it(
		"is found past a process under the pane that has exited and is not reaped",
		needs(lacksLsof),
		async () => {
			const running = await pane(
				await fakeCodex("t-past-zombie", undefined, { zombie: true }),
			);
			await zombieUnder(running);
			expect(
				await terminalSession(
					{ runtime: fakeRuntime(dir), profile: CODEX },
					running,
					"lsof",
				),
			).toBe("t-past-zombie");
			expect(
				await terminalSession(
					{ runtime: fakeRuntime(dir), profile: CODEX },
					running,
				),
			).toBe("t-past-zombie");
		},
	);

	// The thread a GUI Agent began, carried on in a terminal Agent: its
	// rollout's session_meta still says app-server started it.
	it("is a thread begun elsewhere and resumed in the TUI, not only one its terminal mode began", async () => {
		const resumed = await pane(
			await fakeCodex("t-from-gui", undefined, { source: "vscode" }),
		);
		expect(
			await terminalSession(
				{ runtime: fakeRuntime(dir), profile: CODEX },
				resumed,
			),
		).toBe("t-from-gui");
	});

	it("is the thread a rollout's name says while Codex is still writing its first line", async () => {
		const writing = await pane(
			await fakeCodex("t-writing", undefined, {
				firstLine: '{"type":"session_meta","payload":{"id":"t-wr',
			}),
		);
		expect(
			await terminalSession(
				{ runtime: fakeRuntime(dir), profile: CODEX },
				writing,
			),
		).toBe("t-writing");
	});

	it("says what was in the pane when it has no thread", async () => {
		const quiet = await pane(': >"$READY"; exec sleep 30');
		// It touched `ready` as the shell it still was: the pane is `sleep`
		// once the shell has exec'd it.
		await commandIs(quiet, "sleep");
		const refusal = await drawnAs(
			terminalSession({ runtime: fakeRuntime(dir), profile: CODEX }, quiet),
		);
		expect(refusal).toMatchObject({
			code: "conversation_not_resumable",
			detail: expect.stringMatching(
				/ペーンに Codex のプロセスがありません.*調べたプロセス: .*sleep \(\d+\)/,
			) as string,
		});
	});
});

describe("the thread a pane's Codex holds open", () => {
	const record = (
		pid: number,
		path: string,
		mtime: number,
		meta: unknown,
	): string =>
		`codex\t${String(pid)}\t${String(mtime)}\t${path}\n${typeof meta === "string" ? meta : JSON.stringify(meta)}\n`;
	const meta = (id: string, source: unknown) => ({
		type: "session_meta",
		payload: { id, source },
	});
	const at = (id: string) =>
		`/u/.codex/sessions/2026/10/22/rollout-2026-10-22T09-00-00-${id}.jsonl`;

	it("is the one written last, never a subagent's however it is spelled", () => {
		const records = parsePaneRecords(
			"proc\t10\t\tcodex\n\n" +
				record(10, at("a"), 100, meta("a", "cli")) +
				record(10, at("b"), 300, meta("b", { subAgent: "review" })) +
				record(10, at("c"), 250, meta("c", "subagent_compact")) +
				record(10, at("d"), 200, meta("d", "appServer")),
		);
		expect(codexPaneThread(records, "pane pid 9")).toBe("d");
	});

	it("takes a readable rollout over one only its name says", () => {
		const records = parsePaneRecords(
			record(10, at("old"), 100, meta("old", "cli")) +
				record(10, at("new"), 200, ""),
		);
		expect(codexPaneThread(records, "pane pid 9")).toBe("old");
	});

	it("says which processes it looked at, what it passed over and why lsof could not say", () => {
		const records = parsePaneRecords(
			"proc\t9\t\tzsh\n\n" +
				"proc\t10\t\t/opt/homebrew/bin/codex\n\n" +
				record(10, at("h"), 100, meta("h", { subagent: {} })) +
				"note\t\t\tlsof exited 1 listing the files of processes 9,10\n\n",
		);
		expect(() => codexPaneThread(records, "pane pid 9")).toThrow(
			/まだスレッドを開いていません.*調べたプロセス: zsh \(9\), \/opt\/homebrew\/bin\/codex \(10\)。 開いているが選ばなかったロールアウト: .*rollout-2026-10-22T09-00-00-h\.jsonl \(サブエージェントのもの\)。 lsof exited 1/,
		);
	});
});
