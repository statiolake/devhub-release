/**
 * That the routed sites actually go through the runtime.
 *
 * The main assertion of this step is negative and lives everywhere else: every
 * existing suite still passes, because nothing about a local Workspace
 * changed. What that cannot show is the thing the step was for — that `git`,
 * the folder probes and the `HEAD` watcher now ask a `Runtime` rather than the
 * machine main happens to be on. A site that quietly kept its own `spawn` or
 * its own `stat` would pass every one of those suites and be exactly the bug
 * the seam exists to make impossible, so it is asserted here with a runtime
 * that is not this machine and could not be mistaken for it.
 */

import { aWorkspaceId } from "../../model/ids.testKit.js";
import { anExecResult } from "./runtime.testKit.js";
import { readsTexts, savesTexts } from "./textFile.testKit.js";
import { THIS_MACHINE } from "../../model/machineId.js";
import { TRUSTING } from "../shell/gitRepository.testKit.js";
import { IDENTITY_PATH_MAP } from "./pathMap.js";
import { Buffer } from "node:buffer";
import { describe, expect, it } from "vitest";
import { NamedFailure } from "../../model/failure.js";
import { runGit } from "../shell/git.js";
import { HeadWatcher } from "../shell/headWatcher.js";
import {
	folderIsDirectory,
	readWorktreeFolder,
} from "../shell/worktreeFolder.js";
import { LOCAL_CADENCE } from "./local.js";
import {
	RuntimeFileError,
	type ExecRequest,
	type ExecResult,
	type FileKind,
	type Runtime,
	type TerminalLauncher,
	type TerminalLauncherSpec,
	type ToolProgram,
	type NodeProgram,
	type TmuxProgram,
	type Watcher,
} from "./runtime.js";

/**
 * A runtime that answers nothing and remembers everything.
 *
 * It runs no process and touches no disk, so a site that has *not* been routed
 * cannot accidentally pass by doing the real thing on this machine.
 */
class RecordingRuntime implements Runtime {
	resumed(): void {
		// Nothing to re-establish in a double.
	}
	silence(): undefined {
		return undefined;
	}
	reach(): Promise<void> {
		return Promise.resolve();
	}
	openQuietly(): Promise<boolean> {
		return Promise.resolve(true);
	}
	tailscaleSignIn(): undefined {
		return undefined;
	}
	cancelTailscaleSignIn(): void {
		return undefined;
	}
	retryTailscaleSignIn(): Promise<void> {
		return Promise.resolve();
	}

	readonly id = THIS_MACHINE;
	readonly names = { host: "the fake" };
	readonly cadence = LOCAL_CADENCE;
	readonly paths = IDENTITY_PATH_MAP;
	readonly execs: ExecRequest[] = [];
	readonly stats: string[] = [];
	readonly reads: string[] = [];
	readonly watched: string[] = [];
	readonly removed: string[] = [];
	answer: ExecResult = anExecResult({
		stdout: "",
		stderr: "",
	});
	kinds: Record<string, FileKind> = {};
	contents: Record<string, string> = {};

	home(): Promise<string> {
		return Promise.resolve("/home/fake");
	}
	environment(): Promise<Readonly<Record<string, string>>> {
		return Promise.resolve({ PATH: "/fake/bin" });
	}
	terminalLauncher(_spec: TerminalLauncherSpec): Promise<TerminalLauncher> {
		return Promise.resolve({
			unreachable: undefined,
			binDirectory: undefined,
		});
	}
	forwardLoopbackPort() {
		return Promise.resolve({ to: undefined, close: () => Promise.resolve() });
	}
	resolveProgram(configured: string) {
		return Promise.resolve({
			kind: "command_name" as const,
			value: configured,
		});
	}
	exec(request: ExecRequest): Promise<ExecResult> {
		this.execs.push(request);
		return Promise.resolve(this.answer);
	}

	claudeShell(): Promise<Readonly<Record<string, string>>> {
		return Promise.resolve({});
	}

	devhubProgram(): Promise<ToolProgram> {
		return Promise.resolve({ kind: "resolved" as const, path: "devhub" });
	}

	rgProgram(): Promise<ToolProgram> {
		return Promise.resolve({ kind: "resolved" as const, path: "rg" });
	}

	nodeProgram(): Promise<NodeProgram> {
		return Promise.resolve({
			kind: "resolved" as const,
			path: "node",
			environment: {},
		});
	}

	tmuxProgram(): Promise<TmuxProgram> {
		return Promise.resolve({
			kind: "resolved" as const,
			path: "/usr/bin/tmux",
			environment: {},
		});
	}

	spawnPty(): never {
		throw new Error("not asked for in these cases");
	}
	spawnStream(): never {
		throw new Error("not asked for in these cases");
	}
	stat(path: string): Promise<FileKind> {
		this.stats.push(path);
		return Promise.resolve(this.kinds[path] ?? "absent");
	}
	readFile = readsTexts((path) => {
		this.reads.push(path);
		return this.contents[path];
	});
	saveFile = savesTexts(() => undefined);
	scratchDirectory(): Promise<string> {
		return Promise.resolve("/home/fake/.devhub/tmp");
	}
	readdir(): Promise<readonly never[]> {
		return Promise.resolve([]);
	}
	removeTree(path: string): Promise<void> {
		this.removed.push(path);
		return Promise.resolve();
	}
	makeDirectory(): Promise<void> {
		return Promise.resolve();
	}
	realpath(path: string): Promise<string> {
		return Promise.resolve(path);
	}
	linkAt(): Promise<undefined> {
		return Promise.resolve(undefined);
	}
	watchGitDirectory(worktree: string): Promise<Watcher> {
		this.watched.push(worktree);
		return Promise.resolve({ close: () => {} });
	}
	reading() {
		return {
			id: this.id,
			connected: true,
			masterPid: undefined,
			medianRoundTripMs: 0,
			reconcileIntervalMs: this.cadence.reconcileIntervalMs,
			execsLastMinute: this.execs.length,
			muxSessionsHeld: 0,
			muxSessionsWaiting: 0,
			muxFallbacks: 0,
			loginEnvironmentNames: [],
			lastFailure: undefined,
		};
	}
}

describe("git", () => {
	it("runs on the machine its command names, as an argv", async () => {
		const runtime = new RecordingRuntime();
		runtime.answer = { ...runtime.answer, stdout: Buffer.from("main\n") };
		const branch = await runGit(
			{ runtime, git: "/opt/git", trust: TRUSTING },
			["rev-parse", "--abbrev-ref", "it's HEAD"],
			{ cwd: "/srv/app" },
		);
		expect(branch).toBe("main\n");
		expect(runtime.execs).toHaveLength(1);
		expect(runtime.execs[0]?.argv).toEqual([
			"/opt/git",
			"rev-parse",
			"--abbrev-ref",
			// One argument, not three, and nothing quoted into it: the quoting
			// belongs to whichever runtime needs it, not to the caller.
			"it's HEAD",
		]);
		expect(runtime.execs[0]?.cwd).toBe("/srv/app");
		// The machine's own environment, asked of the runtime: the caller
		// hands git none of its own.
		expect(runtime.execs[0]?.env).toEqual({ PATH: "/fake/bin" });
	});

	it("still says what git said when git refused", async () => {
		const runtime = new RecordingRuntime();
		runtime.answer = anExecResult({
			code: 128,
			stdout: "",
			stderr: Buffer.from("warning: nothing\nfatal: Repository not found\n"),
		});
		await expect(
			runGit({ runtime, git: "git" }, ["fetch"]),
		).rejects.toMatchObject({
			wire: { summary: "fatal: Repository not found (local: git fetch)" },
		});
	});
});

describe("the folder probes", () => {
	it("ask the runtime, and read the marker through it", async () => {
		const runtime = new RecordingRuntime();
		runtime.kinds["/srv/app/.git"] = "file";
		runtime.contents["/srv/app/.git"] =
			"gitdir: /srv/repo/.git/worktrees/feature\n";
		expect(await readWorktreeFolder(runtime, "/srv/app")).toEqual({
			root: "/srv/app",
			mainWorktree: "/srv/repo",
			gitdir: "/srv/repo/.git/worktrees/feature",
		});
		expect(runtime.stats).toEqual(["/srv/app/.git"]);
		expect(runtime.reads).toEqual(["/srv/app/.git"]);
	});

	it("keep not-there and could-not-look apart across the seam", async () => {
		const runtime = new RecordingRuntime();
		// Nothing there: an answer.
		expect(await folderIsDirectory(runtime, "/srv/gone")).toBe(false);
		// Could not look: a failure, with the errno in it, because a close that
		// read this as "already gone" would delete a worktree that is still
		// sitting there with work in it.
		const refusing = new RecordingRuntime();
		refusing.stat = () => Promise.reject(new RuntimeFileError("/srv/x", "EIO"));
		await expect(folderIsDirectory(refusing, "/srv/x")).rejects.toBeInstanceOf(
			NamedFailure,
		);
		await expect(folderIsDirectory(refusing, "/srv/x")).rejects.toMatchObject({
			wire: {
				summary:
					"/srv/x を読み込めませんでした（ディスクの読み書きに失敗しました）。",
				technical: "EIO",
			},
		});
	});
});

describe("the head watcher", () => {
	it("arms through the runtime each checkout names", async () => {
		const first = new RecordingRuntime();
		const second = new RecordingRuntime();
		const watcher = new HeadWatcher(
			() => {},
			() => {},
		);
		await watcher.arm([
			{ key: aWorkspaceId("w-1"), worktree: "/srv/one", runtime: first },
			{ key: aWorkspaceId("w-2"), worktree: "/srv/two", runtime: second },
		]);
		expect(first.watched).toEqual(["/srv/one"]);
		expect(second.watched).toEqual(["/srv/two"]);
		expect(watcher.armedCount).toBe(2);
		watcher.stop();
	});

	it("reports a checkout whose runtime cannot watch it", async () => {
		const runtime = new RecordingRuntime();
		runtime.watchGitDirectory = () =>
			Promise.reject(new Error("/srv/one/.git does not exist"));
		const watcher = new HeadWatcher(
			() => {},
			() => {},
		);
		await watcher.arm([
			{ key: aWorkspaceId("w-1"), worktree: "/srv/one", runtime },
		]);
		expect(watcher.armedCount).toBe(0);
		expect(watcher.failures()).toEqual([
			{
				key: "w-1",
				worktree: "/srv/one",
				reason: "/srv/one/.git does not exist",
			},
		]);
		watcher.stop();
	});

	it("says a watch that ended and cannot begin again, until it is back", async () => {
		const runtime = new RecordingRuntime();
		let trouble: (failure: unknown) => void = () => {};
		runtime.watchGitDirectory = (
			_worktree: string,
			_onChange?: () => void,
			told?: (failure: unknown) => void,
		) => {
			if (told !== undefined) trouble = told;
			return Promise.resolve({ close: () => {} });
		};
		let told = 0;
		const watcher = new HeadWatcher(
			() => {},
			() => {
				told += 1;
			},
		);
		await watcher.arm([
			{ key: aWorkspaceId("w-1"), worktree: "/srv/one", runtime },
		]);
		expect(watcher.failures()).toEqual([]);
		trouble(new Error("EIO"));
		expect(watcher.failures()).toEqual([
			{ key: "w-1", worktree: "/srv/one", reason: "EIO" },
		]);
		trouble(undefined);
		expect(watcher.failures()).toEqual([]);
		expect(told).toBe(2);
		watcher.stop();
	});
});
