/**
 * That an Agent, a terminal and a window all reach the Workspace's machine: a
 * site that kept one adapter for everything would pass every suite on this Mac.
 *
 * Two machines throughout, both fakes, neither of them this one.
 */

import type { PageOf } from "../../model/page.js";
import { OWNER } from "../terminal/tmux.testKit.js";
import { anExecResult } from "../runtime/runtime.testKit.js";
import { loopTurn } from "../../model/waiting.testKit.js";
import { aPtySpec } from "../pty/ptyServer.testKit.js";
import { aPtyLaunch } from "../terminal/pty.testKit.js";
import { remoteProfileTag } from "../runtime/profileTag.js";
import {
	anAgentId,
	aWorkspaceId,
	aPtyId,
	aPageId,
} from "../../model/ids.testKit.js";
import {
	type MachineId,
	isThisMachine,
	THIS_MACHINE,
	machineOfHost,
} from "../../model/machineId.js";
import { readsTexts } from "../runtime/textFile.testKit.js";
import { mine, addRunningAgent } from "../../model/agents.testKit.js";
import { defaultConfig } from "../../model/config.js";
import { describe, expect, it, vi } from "vitest";
import { AgentSessions } from "../agent/sessions.js";
import { tmuxPtyServers } from "../pty/tmux/tmuxPtyServer.js";
import { AppModel } from "../../model/appModel.js";
import { AgentProfile } from "../../model/agentProfile.js";
import { agentProfileId, type AgentId } from "../../model/ids.js";
import { Workspace } from "../../model/workspace.js";
import { workspaceLocation } from "../../model/location.js";
import { engineOn } from "../agentEngine/inMain.testKit.js";
import {
	TerminalRuntimes,
	type TerminalRuntimesOptions,
} from "../terminal/terminalRuntimes.js";
import { remoteCliBinDirectory } from "../terminal/launcher.js";
import { TerminalSurfaces } from "../terminal/surfaces.js";
import {
	CancellationToken,
	portFailure,
	pageTarget,
	sameTarget,
} from "../terminal/ports.js";
import type { AttachmentManager } from "../terminal/attachments.js";
import { FakePtyServer } from "../pty/fakePtyServer.testKit.js";
import type { PtyLaunch, PtyPlan } from "../terminal/pty.js";
import type {
	ExecRequest,
	ExecResult,
	FileKind,
	TerminalLauncher,
	TmuxProgram,
} from "../runtime/runtime.js";
import { bothRead } from "../../model/refusal.js";
import { fakeOf } from "../../model/fake.testKit.js";
import { wireAgentsWith } from "./agentWiring.testKit.js";
import { localWorkspace } from "../../model/workspaces.testKit.js";
import { RecordingRuntime } from "../runtime/recordingRuntime.testKit.js";

const terminalPage = (id: string): PageOf<"terminal"> => ({
	id: aPageId(id),
	content: { kind: "terminal", ptyId: aPtyId(`pty-${id}`) },
});

/**
 * A machine whose every command is refused: what is asserted is *which machine
 * was asked*, and a fake that answered tmux's protocol would be a second tmux
 * to keep true.
 */
class FakeMachine extends RecordingRuntime {
	/** What the refusal of every command says on stderr. */
	refusal = "";
	readonly ptys: PtyLaunch[] = [];

	override terminalLauncher(): Promise<TerminalLauncher> {
		return Promise.resolve({
			unreachable: undefined,
			binDirectory: `${this.homeDirectory}/.devhub/terminal/bin-tag`,
		});
	}
	override exec(request: ExecRequest): Promise<ExecResult> {
		this.execs.push(request);
		return Promise.resolve(anExecResult({ code: 1, stderr: this.refusal }));
	}
	/** By its bare name, so the recorded requests say that tmux was asked for. */
	override tmuxProgram(): Promise<TmuxProgram> {
		return Promise.resolve({
			kind: "resolved" as const,
			path: "tmux",
			// A tmux DevHub shipped to a host has its terminfo database beside it.
			environment: (isThisMachine(this.id)
				? {}
				: {
						TERMINFO: `${this.homeDirectory}/.devhub-server/tmux/3.7c/terminfo`,
					}) as Readonly<Record<string, string>>,
		});
	}
	ptyPlan(request: PtyLaunch): PtyPlan {
		this.ptys.push(request);
		return { launch: request, ended: () => {} };
	}
	override stat(): Promise<FileKind> {
		return Promise.resolve("directory");
	}
	override readFile = readsTexts(() => "");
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
		runtimes: terminalRuntimes([a, b], async (host) => {
			installs.push(host.id);
		}),
		installs,
	};
}

/** The adapters of a DevHub that runs nothing yet, whose `devhub` a host gets by `install`. */
const terminalRuntimes = (
	on: readonly FakeMachine[],
	install: TerminalRuntimesOptions["installDevhubCommand"] = async () => {},
) =>
	new TerminalRuntimes({
		runtime: (machine) => on.find((one) => one.id === machine)!,
		settings: { config: defaultConfig() },
		effectiveSocketName: "devhub",
		controlSocketPath: "/home/here/.devhub/control.sock",
		owner: OWNER,
		named: () => ({ workspaceIds: new Set(), agentIds: new Set() }),
		installDevhubCommand: install,
	});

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
		const here = await runtimes.for(a.id);
		const there = await runtimes.for(b.id);
		expect(here.machine).toBe("local");
		expect(there.machine).toBe("ssh:build.example.com");
		expect(here.streamClient().cwd).toBe("/home/here");
		expect(there.streamClient().cwd).toBe("/home/there");
	});

	it("hands the same machine the same adapter, and never two", async () => {
		const { b, runtimes } = machines();
		const [first, second] = await Promise.all([
			runtimes.for(b.id),
			runtimes.for(b.id),
		]);
		expect(first).toBe(second);
		expect(await runtimes.live()).toEqual([first]);
	});

	/**
	 * `ssh.ts` merges what it is given *over* the host's login environment: with
	 * this Mac's, a host's tmux server had a Mac `PATH` and a `TMPDIR` of
	 * `/var/folders/…`, `os.tmpdir()` in a pane answered with it, and `devhub -`
	 * and `devhub --wait` there failed with ENOENT.
	 */
	it("runs each machine's tmux in that machine's own environment", async () => {
		const { a, b, runtimes } = machines();
		const here = await runtimes.for(a.id);
		const there = await runtimes.for(b.id);

		expect(here.streamClient().env["PATH"]).toBe("/opt/here/bin:/usr/bin");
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

	it("starts each machine's tmux server in that machine's own environment", async () => {
		const { a, b, runtimes } = machines();
		const sessions = new AgentSessions(
			tmuxPtyServers((machine) => runtimes.for(machine)),
		);
		const startedIn = async (machine: FakeMachine) => {
			machine.refusal = "no server running on /tmp/tmux-1000/devhub";
			await expect(
				sessions.launch({
					machine: machine.id,
					agentId: anAgentId("00000000-0000-4000-8000-0000000000a1"),
					workspaceId: aWorkspaceId("00000000-0000-4000-8000-0000000000w1"),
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

	it("installs a host's devhub command before its panes can exist", async () => {
		const { a, b, installs } = machines();
		const { promise: gate, resolve: release } = Promise.withResolvers<void>();
		const runtimes = terminalRuntimes([a, b], async (host) => {
			installs.push(host.id);
			await gate;
		});
		await runtimes.for(a.id);
		let built = false;
		const there = runtimes.for(b.id).then(() => {
			built = true;
		});
		await loopTurn();
		// Nothing for this Mac.
		expect(installs).toEqual(["ssh:build.example.com"]);
		expect(built).toBe(false);
		release();
		await there;
		expect(built).toBe(true);
	});

	/**
	 * Without it a shipped tmux refuses with `missing or unsuitable terminal:
	 * xterm-256color`.
	 */
	it("tells the stream's client what that machine's tmux needs", async () => {
		const { a, b, runtimes } = machines();
		expect(
			(await runtimes.for(a.id)).streamClient().env["TERMINFO"],
		).toBeUndefined();
		expect((await runtimes.for(b.id)).streamClient().env["TERMINFO"]).toBe(
			"/home/there/.devhub-server/tmux/3.7c/terminfo",
		);
	});

	it("forgets a machine no Workspace is on any more", async () => {
		const { b, runtimes } = machines();
		const before = await runtimes.for(b.id);
		runtimes.forget(b.id);
		expect(await runtimes.for(b.id)).not.toBe(before);
	});
});

describe("a round about one machine", () => {
	it("asks that machine, and never the other", async () => {
		const { a, b, runtimes } = machines();
		const sessions = new AgentSessions(
			tmuxPtyServers((machine) => runtimes.for(machine)),
		);
		// Refused: this fake speaks no tmux.
		await expect(sessions.list(b.id)).rejects.toThrow();
		expect(b.execs.length).toBeGreaterThan(0);
		expect(a.execs).toHaveLength(0);
		for (const request of b.execs) expect(request.argv[0]).toBe("tmux");
	});

	it("launches an Agent on the machine its Workspace is on", async () => {
		const { a, b, runtimes } = machines();
		const sessions = new AgentSessions(
			tmuxPtyServers((machine) => runtimes.for(machine)),
		);
		await expect(
			sessions.launch({
				machine: b.id,
				agentId: anAgentId("00000000-0000-4000-8000-0000000000a1"),
				workspaceId: aWorkspaceId("00000000-0000-4000-8000-0000000000w1"),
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
		const there = await runtimes.for(b.id);
		there.ptyPlan(
			aPtyLaunch({
				args: ["-L", "devhub", "attach-session", "-t", "agent"],
				cwd: "/home/there",
				cols: 80,
				rows: 24,
			}),
		);
		expect(b.ptys).toHaveLength(1);
		expect(b.ptys[0]?.args).toContain("attach-session");
	});

	it("is asked for from the adapter the target names", async () => {
		const { b, runtimes } = machines();
		const asked: MachineId[] = [];
		const surfaces = new TerminalSurfaces({
			runtimeFor: async (machine) => {
				asked.push(machine);
				return runtimes.for(machine);
			},
			attachments: fakeOf<AttachmentManager>("AttachmentManager", {
				beginAttach: () => ({
					cancel: new CancellationToken(),
					release: () => undefined,
				}),
			}),
		});
		await surfaces
			.attach({
				target: {
					kind: "page",
					machine: b.id,
					workspaceId: aWorkspaceId("00000000-0000-4000-8000-0000000000w1"),
					page: terminalPage("rabcd1234"),
					root: "/srv/api",
				},
				surfaceKey: "surface",
				viewLabel: "view",
				size: { cols: 80, rows: 24, pixelWidth: 0, pixelHeight: 0 },
				route: { page: {}, channelId: "c" },
			})
			.catch(() => undefined);
		expect(asked).toEqual([b.id]);
	});
});

describe("targets carry their machine", () => {
	it("keeps two hosts' identical paths apart", () => {
		const here = pageTarget(
			THIS_MACHINE,
			aWorkspaceId("00000000-0000-4000-8000-0000000000w1"),
			terminalPage("r0000000a"),
			"/srv/api",
		);
		const there = pageTarget(
			machineOfHost("build.example.com"),
			aWorkspaceId("00000000-0000-4000-8000-0000000000w1"),
			terminalPage("r0000000a"),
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
		const runtimes = terminalRuntimes([b]);
		const adapter = await runtimes.for(b.id);
		expect(adapter.adapterAvailable).toBe(false);
		expect(adapter.unavailableReason?.message).toBe(
			"DevHub could not put a tmux on build.example.com: no route to host",
		);
		missing.mockRestore();
	});
});

describe("what a close confirmation is told about a Workspace's terminals", () => {
	it("is asked of that Workspace's machine, and says which machine when it cannot answer", async () => {
		const { a, b, runtimes } = machines();
		const here = await runtimes.for(a.id);
		const there = await runtimes.for(b.id);
		// The fake refuses every tmux command.
		await expect(there.ptyList()).rejects.toBeDefined();
		expect(b.execs.length).toBeGreaterThan(0);
		expect(a.execs).toHaveLength(0);
		expect(here.machine).toBe("local");
	});
});

/** Two Workspaces, one on each machine, one Agent in each. */
function twoMachineModel(here: string, there: string): AppModel {
	const localId = aWorkspaceId("00000000-0000-4000-8000-0000000000c1");
	const remoteWorkspace = aWorkspaceId("00000000-0000-4000-8000-0000000000c2");
	// The local one is the model's Scratch: a model is made with one.
	const model = new AppModel(localWorkspace("/projects/widget", localId));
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
	const profile = mine;
	addRunningAgent(model, localId, anAgentId(here), profile);
	addRunningAgent(model, remoteWorkspace, anAgentId(there), profile);
	return model;
}

describe("a reconcile round is about one machine's Agents", () => {
	/** A machine's PTY server that runs these Agents. */
	function serverWith(agentIds: readonly AgentId[]): FakePtyServer {
		const server = new FakePtyServer();
		for (const agentId of agentIds)
			void server.spawn(
				aPtySpec({
					id: aPtyId(`pty-${agentId}`),
					owner: { kind: "agent", agentId },
					workspaceId: aWorkspaceId("w"),
					root: "/",
				}),
			);
		return server;
	}

	it("leaves the other machine's Agents exactly where they were", async () => {
		const HERE = anAgentId("00000000-0000-4000-8000-00000000000a");
		const THERE = anAgentId("00000000-0000-4000-8000-00000000000b");
		const model = twoMachineModel(HERE, THERE);
		const { adapter } = wireAgentsWith({
			ptys: (machine) =>
				Promise.resolve(serverWith(isThisMachine(machine) ? [HERE] : [THERE])),
			model: () => model,
			machineRuntime: noGuiAgentHere,
			report: noGuiAgentHere,
		});

		const here = await adapter.reconcile(THIS_MACHINE);
		expect(here.observations.map((one) => one.agentId)).toEqual([HERE]);
		expect(here.exited).toEqual([]);

		const there = await adapter.reconcile(machineOfHost("build.example.com"));
		expect(there.observations.map((one) => one.agentId)).toEqual([THERE]);
		expect(there.exited).toEqual([]);
	});
});

describe("a launch the Agent port refuses", () => {
	it("says what the port called it, not that the runtime is missing", async () => {
		// The Workspace on the host.
		const WORKSPACE = aWorkspaceId("00000000-0000-4000-8000-0000000000c2");
		const model = twoMachineModel(
			"00000000-0000-4000-8000-00000000000a",
			"00000000-0000-4000-8000-00000000000b",
		);
		const { adapter } = wireAgentsWith({
			ptys: () => {
				const server = new FakePtyServer();
				server.spawn = () => Promise.reject(portFailure("conflict"));
				return Promise.resolve(server);
			},
			model: () => model,
			machineRuntime: () => machines().b,
			report: noGuiAgentHere,
			engine: engineOn(noGuiAgentHere),
		});

		const result = await adapter.launch(
			WORKSPACE,
			anAgentId("550e8400-e29b-41d4-a716-4466554400a0"),
			AgentProfile.create(
				agentProfileId("shell"),
				"Shell",
				"custom",
				"/bin/sh",
			),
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

/** Every Agent here is a terminal. */
function noGuiAgentHere(): never {
	throw new Error("a terminal Agent's round asked for a GUI Agent's host");
}
