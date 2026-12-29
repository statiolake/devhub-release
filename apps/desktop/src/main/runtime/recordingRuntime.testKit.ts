/** A machine of nobody's, for the tests that ask which one was asked. */

import type { FolderWatch } from "./followedFolder.js";
import { LOCAL_CADENCE } from "./local.js";
import type { MachineNames } from "../../model/machineName.js";
import { THIS_MACHINE, type MachineId } from "../../model/machineId.js";
import { IDENTITY_PATH_MAP } from "./pathMap.js";
import { anExecResult } from "./runtime.testKit.js";
import { readsTexts, savesTexts } from "./textFile.testKit.js";
import type {
	ExecRequest,
	ExecResult,
	FileKind,
	NodeProgram,
	Runtime,
	TerminalLauncher,
	TerminalLauncherSpec,
	TmuxProgram,
	ToolProgram,
} from "./runtime.js";

/**
 * A runtime that answers nothing and remembers everything.
 *
 * It runs no process and touches no disk, so a site that has *not* been routed
 * cannot accidentally pass by doing the real thing on this machine.
 */
export class RecordingRuntime implements Runtime {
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

	constructor(
		readonly id: MachineId = THIS_MACHINE,
		readonly names: MachineNames = { host: "the fake" },
		protected readonly homeDirectory = "/home/fake",
		/** What a shell on *this* machine has, which is nobody else's business. */
		private readonly loginEnvironment: Readonly<Record<string, string>> = {
			PATH: "/fake/bin",
		},
	) {}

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
		return Promise.resolve(this.homeDirectory);
	}
	environment(): Promise<Readonly<Record<string, string>>> {
		return Promise.resolve(this.loginEnvironment);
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
		return Promise.resolve(`${this.homeDirectory}/.devhub/tmp`);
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
	makePrivateDirectory(): Promise<void> {
		return Promise.resolve();
	}
	realpath(path: string): Promise<string> {
		return Promise.resolve(path);
	}
	linkAt(): Promise<undefined> {
		return Promise.resolve(undefined);
	}
	watchGitDirectory(worktree: string): Promise<FolderWatch> {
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
