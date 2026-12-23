/**
 * That an Agent, a terminal and a window all reach the Workspace's machine.
 *
 * The negative assertion is everywhere else: every existing suite still passes,
 * because nothing about a Workspace on this Mac changed. What those cannot show
 * is the thing this step was for — that a Workspace on a host gets *that host's*
 * tmux server, *that host's* PTY and *that host's* `devhub` command, and that
 * a round about one machine says nothing about the other. A site that kept one
 * adapter for everything would pass every local suite and be exactly the bug
 * the per-machine registry exists to make impossible.
 *
 * Two machines throughout, both fakes, neither of them this one.
 */

import { aPageId, anAgentId } from "../../model/ids.testKit.js";
import {
	type MachineId,
	isThisMachine,
	THIS_MACHINE,
	machineOfHost,
} from "../../model/machineId.js";
import { readsTexts, savesTexts } from "../runtime/textFile.testKit.js";
import { IDENTITY_PATH_MAP } from "../runtime/pathMap.js";
import { addRunningAgent } from "../../model/agents.testKit.js";
import { defaultConfig } from "../../model/config.js";
import { Buffer } from "node:buffer";
import { describe, expect, it, vi } from "vitest";
import { AgentSessions } from "../agent/sessions.js";
import { tmuxPtyServers } from "../pty/tmux/tmuxPtyServer.js";
import { AppModel } from "../../model/appModel.js";
import { AgentProfile } from "../../model/agentProfile.js";
import {
	agentId,
	agentProfileId,
	workspaceId,
	type WorkspaceId,
	type AgentId,
} from "../../model/ids.js";
import { Workspace } from "../../model/workspace.js";
import { workspaceLocation } from "../../model/location.js";
import { NO_GOAL_JUDGE } from "../agent/conversation/ports.testKit.js";
import {
	memoryRecords,
	AGENTS_OFF,
} from "../agent/conversation/limitResume.testKit.js";
import { engineOn } from "../agentEngine/inMain.testKit.js";
import { wireAgents } from "./agentWiring.js";
import { LOCAL_CADENCE } from "../runtime/local.js";
import { TerminalRuntimes } from "../terminal/terminalRuntimes.js";
import {
	remoteCliBinDirectory,
	remoteProfileTag,
} from "../terminal/launcher.js";
import { TerminalSurfaces } from "../terminal/surfaces.js";
import { portFailure, pageTarget, sameTarget } from "../terminal/ports.js";
import type { AttachmentManager } from "../terminal/attachments.js";
import { FakePtyServer } from "../pty/fakePtyServer.testKit.js";
import type { PtyLaunch, PtyPlan } from "../terminal/pty.js";
import type { SettingsResolvedRuntimeWire } from "../../ipc/settings.js";
import type {
	ExecRequest,
	ExecResult,
	FileKind,
	Runtime,
	TerminalLauncher,
	TerminalLauncherSpec,
	ToolProgram,
	NodeProgram,
	TmuxProgram,
	Watcher,
} from "../runtime/runtime.js";
import { bothRead } from "../../model/refusal.js";
import type { MachineNames } from "../../model/machineName.js";
import { fakeOf } from "../../model/fake.testKit.js";

/** A machine that runs nothing and remembers everything it was asked. */
class FakeMachine implements Runtime {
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

	readonly execs: ExecRequest[] = [];
	/** What the refusal of every command says on stderr. */
	refusal = "";
	readonly ptys: PtyLaunch[] = [];

	constructor(
		readonly id: MachineId,
		readonly names: MachineNames,
		private readonly homeDirectory: string,
		/** What a shell on *this* machine has, which is nobody else's business. */
		private readonly loginEnvironment: Readonly<Record<string, string>> = {
			PATH: "/fake/bin",
		},
	) {}

	readonly cadence = LOCAL_CADENCE;
	readonly paths = IDENTITY_PATH_MAP;

	home(): Promise<string> {
		return Promise.resolve(this.homeDirectory);
	}
	environment(): Promise<Readonly<Record<string, string>>> {
		return Promise.resolve(this.loginEnvironment);
	}
	scratchDirectory(): Promise<string> {
		return Promise.resolve(`${this.homeDirectory}/.devhub/tmp`);
	}
	terminalLauncher(_spec: TerminalLauncherSpec): Promise<TerminalLauncher> {
		return Promise.resolve({
			unreachable: undefined,
			binDirectory: `${this.homeDirectory}/.devhub/terminal/bin-tag`,
		});
	}
	forwardLoopbackPort() {
		return Promise.resolve({ to: undefined, close: () => Promise.resolve() });
	}
	resolveProgram(configured: string): Promise<SettingsResolvedRuntimeWire> {
		return Promise.resolve({ kind: "command_name", value: configured });
	}
	exec(request: ExecRequest): Promise<ExecResult> {
		this.execs.push(request);
		// Every tmux command this suite provokes is answered the same way: a
		// refusal, with nothing on stderr unless a case says. What is asserted is *which machine was
		// asked*, and a fake that answered the protocol would be a second tmux
		// to keep true.
		return Promise.resolve({
			code: 1,
			signal: null,
			stdout: Buffer.from(""),
			stderr: Buffer.from(this.refusal),
		});
	}
	/**
	 * A tmux this machine says it has.
	 *
	 * A fake machine installs nothing, so the answer is the name itself — which
	 * is also what makes the routing tests readable: every argv this machine is
	 * asked to run starts with the word `tmux`, so "which machine was asked" is
	 * a question the recorded requests answer on their own.
	 */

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
			path: "tmux",
			// A machine DevHub shipped a tmux to has one thing that tmux needs
			// and the machine cannot supply: the terminfo database that came
			// with it. This machine's own tmux needs nothing.
			environment: (isThisMachine(this.id)
				? {}
				: {
						TERMINFO: `${this.homeDirectory}/.devhub-server/tmux/3.7c/terminfo`,
					}) as Readonly<Record<string, string>>,
		});
	}

	spawnPty(): never {
		throw new Error("not asked for in these cases");
	}
	ptyPlan(request: PtyLaunch): PtyPlan {
		this.ptys.push(request);
		return { launch: request, ended: () => {} };
	}
	spawnStream(): never {
		throw new Error("not asked for in these cases");
	}
	stat(): Promise<FileKind> {
		return Promise.resolve("directory");
	}
	readFile = readsTexts(() => "");
	saveFile = savesTexts(() => undefined);
	readdir(): Promise<readonly never[]> {
		return Promise.resolve([]);
	}
	removeTree(): Promise<void> {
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
	watchGitDirectory(): Promise<Watcher> {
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

function machines(): {
	a: FakeMachine;
	b: FakeMachine;
	runtimes: TerminalRuntimes;
	/** The machines whose `devhub` command was asked for, in order. */
	installs: string[];
} {
	const a = new FakeMachine(THIS_MACHINE, {}, "/home/here", {
		PATH: "/opt/here/bin:/usr/bin",
		TMPDIR: "/var/folders/here/T/",
	});
	const b = new FakeMachine(
		machineOfHost("build.example.com"),
		{ host: "build.example.com" },
		"/home/there",
		{ PATH: "/opt/there/bin:/usr/bin", LANG: "C.UTF-8" },
	);
	const installs: string[] = [];
	return {
		a,
		b,
		runtimes: new TerminalRuntimes({
			settings: { config: defaultConfig() },
			effectiveSocketName: "devhub",
			controlSocketPath: "/home/here/.devhub/control.sock",
			owner: "0123456789abcdef0123456789abcdef",
			named: () => ({ workspaces: new Set(), agents: new Set() }),
			installDevhubCommand: async (host) => {
				installs.push(host.id);
			},
		}),
		installs,
	};
}

/** Where that machine's `devhub` shim lives, derived the way the adapter does. */
async function binDirectoryOn(machine: FakeMachine): Promise<string> {
	return remoteCliBinDirectory(
		await machine.home(),
		"/home/here/.devhub/control.sock",
	);
}

describe("one tmux adapter per machine", () => {
	it("builds one for each, on that machine's own home", async () => {
		const { a, b, runtimes } = machines();
		const here = await runtimes.for(a);
		const there = await runtimes.for(b);
		expect(here.machine).toBe("local");
		expect(there.machine).toBe("ssh:build.example.com");
		expect(here.streamClient().cwd).toBe("/home/here");
		// Not this Mac's `$HOME`: the tmux over there starts its sessions in a
		// directory that only exists over there.
		expect(there.streamClient().cwd).toBe("/home/there");
	});

	it("hands the same machine the same adapter, and never two", async () => {
		const { b, runtimes } = machines();
		const [first, second] = await Promise.all([
			runtimes.for(b),
			runtimes.for(b),
		]);
		// Two adapters for one machine would be two operation gates, so a socket
		// transition held through one would not exclude an attach through the
		// other.
		expect(first).toBe(second);
		expect(await runtimes.live()).toEqual([first]);
	});

	/**
	 * Defect (B): a machine's tmux server ran in *this Mac's* environment.
	 *
	 * The adapter was handed `launchEnvironment(process.env)` by
	 * `appController`, and `ssh.ts` merges what it is given *over* the host's
	 * login environment — so a host's tmux server came up with a Mac `PATH`
	 * naming directories that are not there and a Mac `TMPDIR` naming a
	 * `/var/folders/…` that host has never had. `os.tmpdir()` in a pane then
	 * answered with it, and `devhub -` and `devhub --wait` on the host both
	 * failed with ENOENT on a path nothing could create.
	 */
	it("runs each machine's tmux in that machine's own environment", async () => {
		const { a, b, runtimes } = machines();
		const here = await runtimes.for(a);
		const there = await runtimes.for(b);

		expect(here.streamClient().env["PATH"]).toBe("/opt/here/bin:/usr/bin");
		// Not this Mac's PATH, and not this Mac's TMPDIR either: nothing of the
		// other machine is in here, because nothing of it was ever offered.
		// Its own PATH, behind the folder of the `devhub` installed there, and the
		// terminal's TERM.
		expect(here.streamClient().env["LANG"]).toBeUndefined();
		expect(there.streamClient().env["PATH"]).toBe(
			`${await binDirectoryOn(b)}:/opt/there/bin:/usr/bin`,
		);
		expect(there.streamClient().env["LANG"]).toBe("C.UTF-8");
		expect(there.streamClient().env["TMPDIR"]).toBeUndefined();
		expect(there.streamClient().env["TERM"]).toBe("xterm-256color");
	});

	/**
	 * A server keeps the environment it was started in for its life, and gives
	 * it to every pane: another machine's PATH or TMPDIR there is a folder that
	 * is not on this one.
	 */
	it("starts each machine's tmux server in that machine's own environment", async () => {
		const { a, b, runtimes } = machines();
		const sessions = new AgentSessions(
			tmuxPtyServers((machine) => runtimes.for(machine === a.id ? a : b)),
		);
		const startedIn = async (machine: FakeMachine) => {
			machine.refusal = "no server running on /tmp/tmux-1000/devhub";
			await expect(
				sessions.launch({
					machine: machine.id,
					agentId: "00000000-0000-4000-8000-0000000000a1",
					workspaceId: "00000000-0000-4000-8000-0000000000w1",
					root: "/srv/api",
					command: { file: "claude", args: [], env: {} },
					runs: "cli",
				}),
			).rejects.toThrow();
			const starts = machine.execs.filter(({ argv }) =>
				argv.includes("start-server"),
			);
			expect(starts).toHaveLength(1);
			return starts[0];
		};
		const here = await startedIn(a);
		expect(here?.cwd).toBe("/home/here");
		// The pane tools are in front of the machine's own PATH.
		expect(here?.env?.["PATH"]).toBe(
			"/home/here/.devhub/nvim-bin:/opt/here/bin:/usr/bin",
		);
		expect(here?.env?.["TMPDIR"]).toBe("/var/folders/here/T/");
		expect(here?.env?.["LANG"]).toBeUndefined();

		const there = await startedIn(b);
		expect(there?.cwd).toBe("/home/there");
		const tag = remoteProfileTag("/home/here/.devhub/control.sock");
		expect(there?.env?.["PATH"]).toBe(
			`/home/there/.devhub/terminal/nvim-${tag}:${await binDirectoryOn(b)}:/opt/there/bin:/usr/bin`,
		);
		expect(there?.env?.["TMPDIR"]).toBeUndefined();
		expect(there?.env?.["LANG"]).toBe("C.UTF-8");
	});

	/**
	 * The directory every pane on a host has in front of its PATH holds the
	 * `devhub` that reaches DevHub only once it has been installed there, so
	 * the install comes with the adapter: a host reached for its terminals
	 * and nothing else (no Agent there) still gets its `devhub`.
	 */
	it("installs a host's devhub command before its panes can exist", async () => {
		const { a, b, installs } = machines();
		let release: () => void = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const runtimes = new TerminalRuntimes({
			settings: { config: defaultConfig() },
			effectiveSocketName: "devhub",
			controlSocketPath: "/home/here/.devhub/control.sock",
			owner: "0123456789abcdef0123456789abcdef",
			named: () => ({ workspaces: new Set(), agents: new Set() }),
			installDevhubCommand: async (host) => {
				installs.push(host.id);
				await gate;
			},
		});
		await runtimes.for(a);
		let built = false;
		const there = runtimes.for(b).then(() => {
			built = true;
		});
		await new Promise((resolve) => setImmediate(resolve));
		// This Mac's `devhub` is the person's own: nothing is installed here.
		expect(installs).toEqual(["ssh:build.example.com"]);
		expect(built).toBe(false);
		release();
		await there;
		expect(built).toBe(true);
	});

	/**
	 * The machine's stream is opened with what the executable needs: a tmux
	 * DevHub shipped to a host has its terminfo database beside it, and
	 * without it refuses with `missing or unsuitable terminal:
	 * xterm-256color`.
	 */
	it("tells the stream's client what that machine's tmux needs", async () => {
		const { a, b, runtimes } = machines();
		expect(
			(await runtimes.for(a)).streamClient().env["TERMINFO"],
		).toBeUndefined();
		expect((await runtimes.for(b)).streamClient().env["TERMINFO"]).toBe(
			"/home/there/.devhub-server/tmux/3.7c/terminfo",
		);
	});

	it("forgets a machine no Workspace is on any more", async () => {
		const { b, runtimes } = machines();
		const before = await runtimes.for(b);
		runtimes.forget(b.id);
		expect(await runtimes.for(b)).not.toBe(before);
	});
});

describe("a round about one machine", () => {
	it("asks that machine, and never the other", async () => {
		const { a, b, runtimes } = machines();
		const sessions = new AgentSessions(
			tmuxPtyServers((machine) => runtimes.for(machine === a.id ? a : b)),
		);
		// The answer is a refusal — this fake speaks no tmux — and that is not
		// what is being asserted. Which machine was asked is.
		await expect(sessions.list(b.id)).rejects.toThrow();
		expect(b.execs.length).toBeGreaterThan(0);
		expect(a.execs).toHaveLength(0);
		for (const request of b.execs) expect(request.argv[0]).toBe("tmux");
	});

	it("launches an Agent on the machine its Workspace is on", async () => {
		const { a, b, runtimes } = machines();
		const sessions = new AgentSessions(
			tmuxPtyServers((machine) => runtimes.for(machine === a.id ? a : b)),
		);
		await expect(
			sessions.launch({
				machine: b.id,
				agentId: "00000000-0000-4000-8000-0000000000a1",
				workspaceId: "00000000-0000-4000-8000-0000000000w1",
				root: "/srv/api",
				command: { file: "claude", args: [], env: {} },
				runs: "cli",
			}),
		).rejects.toThrow();
		expect(b.execs.length).toBeGreaterThan(0);
		expect(a.execs).toHaveLength(0);
	});
});

describe("the Agent pane's client", () => {
	it("is started on the machine the session is on", async () => {
		const { b, runtimes } = machines();
		const there = await runtimes.for(b);
		there.ptyPlan({
			file: "/usr/bin/tmux",
			args: ["-L", "devhub", "attach-session", "-t", "agent"],
			cwd: "/home/there",
			cols: 80,
			rows: 24,
			pixelWidth: 0,
			pixelHeight: 0,
			env: {},
		});
		expect(b.ptys).toHaveLength(1);
		expect(b.ptys[0]?.args).toContain("attach-session");
	});

	it("is asked for from the adapter the target names", async () => {
		const { a, b, runtimes } = machines();
		const asked: MachineId[] = [];
		const surfaces = new TerminalSurfaces({
			runtimeFor: async (machine) => {
				asked.push(machine);
				return runtimes.for(machine === a.id ? a : b);
			},
			attachments: fakeOf<AttachmentManager>("AttachmentManager", {
				detachTarget: vi.fn(),
			}),
		});
		await surfaces
			.sessionExists({
				kind: "page",
				machine: b.id,
				workspaceId: "00000000-0000-4000-8000-0000000000w1",
				pageId: aPageId("rabcd1234"),
				root: "/srv/api",
			})
			.catch(() => undefined);
		expect(asked).toEqual([b.id]);
	});
});

describe("targets carry their machine", () => {
	it("keeps two hosts' identical paths apart", () => {
		const here = pageTarget(
			THIS_MACHINE,
			"00000000-0000-4000-8000-0000000000w1",
			aPageId("r0000000a"),
			"/srv/api",
		);
		const there = pageTarget(
			machineOfHost("build.example.com"),
			"00000000-0000-4000-8000-0000000000w1",
			aPageId("r0000000a"),
			"/srv/api",
		);
		expect(sameTarget(here, there)).toBe(false);
	});
});

describe("an adapter for a machine with no tmux", () => {
	it("is unavailable, and its reason names the machine", async () => {
		const b = new FakeMachine(
			machineOfHost("build.example.com"),
			{ host: "build.example.com" },
			"/home/there",
		);
		const missing = vi.spyOn(b, "tmuxProgram").mockResolvedValue({
			kind: "unavailable",
			reason: bothRead(
				"DevHub could not put a tmux on build.example.com: no route to host",
			),
		});
		const runtimes = new TerminalRuntimes({
			settings: { config: defaultConfig() },
			effectiveSocketName: "devhub",
			controlSocketPath: "/home/here/.devhub/control.sock",
			owner: "0123456789abcdef0123456789abcdef",
			named: () => ({ workspaces: new Set(), agents: new Set() }),
			installDevhubCommand: async () => {},
		});
		const adapter = await runtimes.for(b);
		// Not a new predicate: the sentence `RuntimeExecutable.unavailable`
		// already carried, with the host in it. Only terminals and Agents
		// refuse — git and worktrees on that host are unaffected.
		expect(adapter.adapterAvailable).toBe(false);
		// And the sentence is *kept*, not reduced to the boolean. A close
		// confirmation for a Workspace on this host used to draw three rows
		// saying "Could not verify terminal state", which names neither the
		// host nor what went wrong; the reason is what turns that back into a
		// fact somebody can act on.
		expect(adapter.unavailableReason?.message).toBe(
			"DevHub could not put a tmux on build.example.com: no route to host",
		);
		missing.mockRestore();
	});
});

describe("what a close confirmation is told about a Workspace's terminals", () => {
	it("is asked of that Workspace's machine, and says which machine when it cannot answer", async () => {
		const { a, b, runtimes } = machines();
		const here = await runtimes.for(a);
		const there = await runtimes.for(b);
		// The close confirmation reads the machine's PTYs (`terminalWiring`'s
		// `inspect`). The fake refuses every tmux command, so this is the
		// fail-closed path: a refusal, never an empty answer.
		await expect(there.ptyList()).rejects.toBeDefined();
		// Only that machine was asked. A Workspace on the host must not be
		// answered for by the tmux on this Mac.
		expect(b.execs.length).toBeGreaterThan(0);
		expect(a.execs).toHaveLength(0);
		expect(here.machine).toBe("local");
	});
});

/** Two Workspaces, one on each machine, one Agent in each. */
function twoMachineModel(
	here: string,
	there: string,
): { model: AppModel; machineOf: (id: WorkspaceId) => MachineId } {
	const localWorkspace = workspaceId("00000000-0000-4000-8000-0000000000c1");
	const remoteWorkspace = workspaceId("00000000-0000-4000-8000-0000000000c2");
	// The local one is the model's Scratch — a model is made with one — which
	// makes no difference to which machine its Agent is on.
	const model = new AppModel(
		new Workspace(
			localWorkspace,
			workspaceLocation({ kind: "local", path: "/projects/widget" }),
		),
	);
	model.addWorkspace(
		new Workspace(
			remoteWorkspace,
			workspaceLocation({
				kind: "ssh",
				host: "build.example.com",
				path: "/srv/api",
			}),
		),
	);
	const profile = AgentProfile.create(
		agentProfileId("mine"),
		"Mine",
		"custom",
		"my-agent",
	);
	addRunningAgent(model, localWorkspace, agentId(here), profile);
	addRunningAgent(model, remoteWorkspace, agentId(there), profile);
	return {
		model,
		machineOf: (id) =>
			id === remoteWorkspace
				? machineOfHost("build.example.com")
				: THIS_MACHINE,
	};
}

describe("a reconcile round is about one machine's Agents", () => {
	/** A machine's PTY server that has whatever this machine was told to have. */
	function serverWith(agentIds: readonly AgentId[]): FakePtyServer {
		const server = new FakePtyServer();
		for (const agentId of agentIds)
			void server.spawn({
				id: agentId,
				owner: { kind: "agent", agentId },
				workspaceId: "w",
				root: "/",
				keepAfterExit: false,
			});
		return server;
	}

	it("leaves the other machine's Agents exactly where they were", async () => {
		const HERE = anAgentId("00000000-0000-4000-8000-00000000000a");
		const THERE = anAgentId("00000000-0000-4000-8000-00000000000b");
		const model = twoMachineModel(HERE, THERE);
		const { adapter } = wireAgents({
			ptys: (machine) =>
				Promise.resolve(serverWith(isThisMachine(machine) ? [HERE] : [THERE])),
			model: () => model.model,
			machineOf: (workspaceId) => model.machineOf(workspaceId),
			machineRuntime: noGuiAgentHere,
			report: noGuiAgentHere,
			observed: () => undefined,
			clientVersion: "0.0.0-test",
			profileTag: "0123456789ab",
			settings: AGENTS_OFF,
			heldMessages: memoryRecords(),
			goalJudge: NO_GOAL_JUDGE,
			engine: engineOn(noGuiAgentHere),
			folderTrust: {
				check: () =>
					Promise.resolve({
						servers: [],
						leftOut: [],
						programsOff: [],
						keepOut: [],
						projectRoot: "/",
					}),
			},
		});

		const here = await adapter.reconcile(THIS_MACHINE);
		// The Agent over there is not in this round at all — neither observed
		// nor exited. A round that judged it against this machine's session
		// list would have reported a running Agent as ended.
		expect(here.observations.map((one) => one.agentId)).toEqual([HERE]);
		expect(here.exited).toEqual([]);

		const there = await adapter.reconcile(machineOfHost("build.example.com"));
		expect(there.observations.map((one) => one.agentId)).toEqual([THERE]);
		expect(there.exited).toEqual([]);
	});
});

/**
 * What a refused launch is called on the way out.
 *
 * The row a New Agent failed on read "the agent runtime is unavailable" for
 * every launch that ever failed — the adapter flattened whatever the port had
 * said into one diagnostic nothing read, and the wire had nothing left to work
 * from. The port's own word has to reach the caller.
 */
describe("a launch the Agent port refuses", () => {
	it("says what the port called it, not that the runtime is missing", async () => {
		// The Workspace on the host: the launch that failed live was one of
		// these, and the machine is what made it different.
		const WORKSPACE = workspaceId("00000000-0000-4000-8000-0000000000c2");
		const model = twoMachineModel(
			"00000000-0000-4000-8000-00000000000a",
			"00000000-0000-4000-8000-00000000000b",
		);
		const { adapter } = wireAgents({
			ptys: () => {
				const server = new FakePtyServer();
				server.spawn = () => Promise.reject(portFailure("conflict"));
				return Promise.resolve(server);
			},
			model: () => model.model,
			machineOf: (workspaceId) => model.machineOf(workspaceId),
			// A launch on a host says it is starting once the host answers.
			machineRuntime: () => machines().b,
			report: noGuiAgentHere,
			observed: () => undefined,
			clientVersion: "0.0.0-test",
			profileTag: "0123456789ab",
			settings: AGENTS_OFF,
			heldMessages: memoryRecords(),
			goalJudge: NO_GOAL_JUDGE,
			engine: engineOn(noGuiAgentHere),
			folderTrust: {
				check: () =>
					Promise.resolve({
						servers: [],
						leftOut: [],
						programsOff: [],
						keepOut: [],
						projectRoot: "/",
					}),
			},
		});

		const result = await adapter.launch(
			WORKSPACE,
			agentId("550e8400-e29b-41d4-a716-4466554400a0"),
			{
				id: agentProfileId("shell"),
				kind: "shell",
				displayName: "Shell",
				command: "/bin/sh",
				args: [],
				env: new Map(),
				secretEnv: new Map(),
			} as unknown as AgentProfile,
			Promise.resolve(
				fakeOf<Workspace>("Workspace", { id: WORKSPACE, root: "/srv/api" }),
			),
			{ step: () => undefined, held: () => undefined },
		);

		expect(result).toEqual({
			kind: "failed",
			code: "tmux_session_conflict",
			reason: {
				message:
					"マシンが DevHub の要求を実行できませんでした。 (terminal runtime conflict)",
				shown: "マシンが DevHub の要求を実行できませんでした。",
			},
		});
	});
});

/** Every Agent in these tests is a terminal, so nothing reaches for a host. */
function noGuiAgentHere(): never {
	throw new Error("a terminal Agent's round asked for a GUI Agent's host");
}
