/**
 * Launching an Agent, by what its kind makes of it (`presentationOf`).
 *
 * The two differ at launch in one place: the session command. A CLI DevHub
 * draws the conversation of runs in structured mode under the host, with the
 * host's files in a directory made for it first; the person's own command (a
 * `custom` profile) runs as it is.
 */

import { anExecResult } from "../runtime/runtime.testKit.js";
import { aPtySpec } from "../pty/ptyServer.testKit.js";
import { withCommandEnvironment } from "../agent/conversation/codex/commandEnvironment.js";
import {
	type SessionId,
	agentId,
	agentProfileId,
	workspaceId,
	sessionId,
	type AgentId,
} from "../../model/ids.js";
import {
	AgentProfile,
	type AgentProfileKind,
} from "../../model/agentProfile.js";
import { Workspace } from "../../model/workspace.js";
import { workspaceLocation } from "../../model/location.js";
import { FolderTrustRefused, type TrustOutcome } from "../trust/folderTrust.js";
import { addRunningAgent } from "../../model/agents.testKit.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppModel } from "../../model/appModel.js";
import {
	CLAUDE_STRUCTURED_FLAGS,
	NO_SCHEDULES_VARIABLE,
	SCHEDULE_TOOLS,
	SESSION_STATE_VARIABLE,
} from "../agent/conversation/claude/argv.js";
import { CLAUDE_BARE_FLAGS } from "../agent/conversation/claude/bare.js";
import { guiAgentInstructions } from "../agent/conversation/linkInstructions.js";
import { HOST_NAME, HOST_SCRIPT } from "../agent/conversation/hostScript.js";
import type { Runtime } from "../runtime/runtime.js";
import { join } from "node:path";
import { installSecretResolver } from "../secrets/secretLaunch.js";
import { SecretResolver } from "../secrets/resolver.js";
import { SECRETS_PAGE } from "../../model/secretRef.js";
import type { OrchestratorLaunchSkill } from "../orchestrator/orchestratorSkill.js";
import { FakePtyServer } from "../pty/fakePtyServer.testKit.js";
import type { PtySpec } from "../pty/ptyServer.js";
import { NO_GOAL_JUDGE } from "../agent/conversation/ports.testKit.js";
import {
	memoryRecords,
	AGENTS_OFF,
} from "../agent/conversation/limitResume.testKit.js";
import { engineOn } from "../agentEngine/inMain.testKit.js";
import type { Wording } from "../../model/notice.js";
import { wireAgents } from "./agentWiring.js";
import { SessionNotResumable } from "../agent/conversation/failures.js";
import { terminalSession } from "../agent/conversation/terminalSession.js";
import { makeTempDir } from "../../model/temp.testKit.js";
import { OpSource } from "../secrets/sources/op.js";
import { bothRead, Refusal } from "../../model/refusal.js";
import { errorWire, failureLine } from "../../model/failure.js";
import { fakeOf } from "../../model/fake.testKit.js";
import { THIS_MACHINE } from "../../model/machineId.js";

// Which session a CLI in a terminal is in is read from its pane's processes
// (`resume.test.ts` covers that); moving it into a conversation only asks.
vi.mock(
	import("../agent/conversation/terminalSession.js"),
	async (original) => ({
		...(await original()),
		terminalSession: vi.fn(),
	}),
);

const WORKSPACE = workspaceId("00000000-0000-4000-8000-0000000000d1");
const AGENT = agentId("550e8400-e29b-41d4-a716-4466554400d0");
const HOME = "/home/testuser";

/** A host with neither bash nor zsh, given DevHub's bash. */
const DELIVERED_BASH = `${HOME}/.devhub-server/bash/5.3.20/bin/bash`;
const ON_DELIVERED_BASH = {
	CLAUDE_CODE_SHELL: DELIVERED_BASH,
};

function wired(
	claudeShell: () => Promise<Readonly<Record<string, string>>> = () =>
		Promise.resolve({}),
	trust: {
		readonly check?: () => Promise<TrustOutcome>;
		readonly report?: (said: Wording) => void;
		readonly orchestratorSkill?: OrchestratorLaunchSkill;
		readonly recordedSession?: SessionId;
		/** The Agent's host has its files: its PTY runs a host. */
		readonly hostFiles?: boolean;
		/** The ids the Agent ran under before; each still runs. */
		readonly earlier?: readonly AgentId[];
	} = {},
) {
	const model = new AppModel(
		new Workspace(
			WORKSPACE,
			workspaceLocation({ kind: "local", path: "/srv/api" }),
		),
	);
	const spawn = vi.fn((_spec: PtySpec, _cancel?: unknown) => Promise.resolve());
	const respawn = vi.fn((_spec: PtySpec, _cancel?: unknown) =>
		Promise.resolve(),
	);
	// The machine's PTY server: the Agent a round finds runs as pid 4242.
	const server = new FakePtyServer(4242);
	void server.spawn(
		aPtySpec({
			id: AGENT,
			owner: { kind: "agent", agentId: AGENT },
			workspaceId: WORKSPACE,
			root: "/srv/api",
		}),
	);
	for (const id of trust.earlier ?? [])
		void server.spawn(
			aPtySpec({
				id,
				owner: { kind: "agent-host", agentId: id },
				workspaceId: WORKSPACE,
				root: "/srv/api",
			}),
		);
	server.spawn = spawn;
	server.respawn = respawn;
	const makeDirectory = vi.fn(() => Promise.resolve());
	const askedForShell = vi.fn(claudeShell);
	const machineRuntime = () =>
		fakeOf<Runtime>("Runtime", {
			id: "local",
			home: () => Promise.resolve(HOME),
			makeDirectory,
			stat: () => Promise.resolve(trust.hostFiles ? "file" : "absent"),
			claudeShell: askedForShell,
			names: {},
			// A placement (`placeSecret`) answers where it put the file.
			exec: (request: { readonly argv: readonly string[] }) =>
				Promise.resolve(
					anExecResult({
						stdout: `${HOME}/.devhub/secrets/${request.argv[4] ?? ""}\n`,
					}),
				),
			ptyPlan: undefined,
			deepestExisting: undefined,
			linkAt: () => Promise.resolve(undefined),
		});
	const wiring = wireAgents({
		ptys: () => Promise.resolve(server),
		model: () => model,
		machineRuntime,
		report:
			trust.report ??
			(() => {
				throw new Error("nothing ended in these tests");
			}),
		observed: () => undefined,
		clientVersion: "0.0.0-test",
		profileTag: "0123456789ab",
		...(trust.orchestratorSkill === undefined
			? {}
			: { orchestratorSkill: () => trust.orchestratorSkill }),
		recordedSession: () => trust.recordedSession,
		earlierRuns: () => trust.earlier ?? [],
		setProfile: (id, profile) => {
			model.switchAgentProfile(id, profile);
		},
		settings: AGENTS_OFF,
		heldMessages: memoryRecords(),
		goalJudge: NO_GOAL_JUDGE,
		engine: engineOn(machineRuntime),
		folderTrust: {
			check:
				trust.check ??
				(() =>
					Promise.resolve({
						servers: [],
						leftOut: [],
						programsOff: [],
						keepOut: [],
						projectRoot: "/srv/api",
					})),
		},
	});
	/** An Agent asked for: the model has it, and its launch is answered. */
	const launch = (profile: AgentProfile, name: string) => {
		model.addAgent(WORKSPACE, AGENT, profile, undefined, name);
		return wiring.adapter.launch(
			WORKSPACE,
			AGENT,
			profile,
			Promise.resolve(
				fakeOf<Workspace>("Workspace", { id: WORKSPACE, root: "/srv/api" }),
			),
			{ step: () => undefined, held: () => undefined },
		);
	};
	return {
		launch,
		wiring,
		model,
		server,
		spawn,
		respawn,
		makeDirectory,
		askedForShell,
	};
}

function profile(kind: AgentProfileKind): AgentProfile {
	return AgentProfile.create(
		agentProfileId(kind),
		kind === "claude" ? "Claude" : "Codex",
		kind,
		kind,
		["--model", "opus"],
		new Map([["EXAMPLE", "1"]]),
	);
}

describe("launching a Claude Agent", () => {
	it("runs claude in structured mode under the host, in a directory made for it first", async () => {
		const { launch, spawn, makeDirectory } = wired();

		const result = await launch(profile("claude"), "Claude 1");

		expect(result).toMatchObject({ kind: "started" });
		const directory = `${HOME}/.devhub/agents-0123456789ab/${AGENT}`;
		expect(makeDirectory).toHaveBeenCalledWith(directory);
		expect(spawn).toHaveBeenCalledWith(
			expect.objectContaining({
				id: AGENT,
				workspaceId: WORKSPACE,
				root: "/srv/api",
				command: {
					file: "/bin/sh",
					args: [
						"-c",
						HOST_SCRIPT,
						HOST_NAME,
						directory,
						"claude",
						"--model",
						"opus",
						...CLAUDE_STRUCTURED_FLAGS,
						"--disallowedTools",
						...SCHEDULE_TOOLS,
						"--append-system-prompt",
						guiAgentInstructions(undefined),
					],
					env: {
						EXAMPLE: "1",
						[NO_SCHEDULES_VARIABLE]: "1",
						[SESSION_STATE_VARIABLE]: "1",
					},
				},
			}),
			expect.anything(),
		);
	});
});

describe("resuming an Agent whose session under an earlier id still runs", () => {
	const LEFT = agentId("550e8400-e29b-41d4-a716-4466554400d9");
	const SESSION = "0199a213-81c0-7800-8aa1-bbab2a035a53";
	const resuming = AgentProfile.create(
		agentProfileId("codex"),
		"Codex",
		"codex",
		"codex",
		["resume", SESSION],
	);

	it("ends that session before the new one starts, and says so on the log", async () => {
		const said = vi.spyOn(console, "log").mockImplementation(() => undefined);
		const { launch, server, spawn } = wired(undefined, { earlier: [LEFT] });
		spawn.mockImplementation(() => {
			expect(server.killed).toEqual([LEFT]);
			return Promise.resolve();
		});

		const result = await launch(resuming, "Codex 1");

		expect(result).toMatchObject({ kind: "started" });
		expect(spawn).toHaveBeenCalledOnce();
		expect(said.mock.calls.flat().join("\n")).toContain(
			`agent ${AGENT}: ended its earlier session ${LEFT}`,
		);
		said.mockRestore();
	});

	it("leaves what an Agent DevHub has open runs, and what a start afresh finds", async () => {
		const { launch, server, model } = wired(undefined, { earlier: [LEFT] });
		model.addAgent(WORKSPACE, LEFT, resuming, undefined, "Codex 0");
		expect(await launch(resuming, "Codex 1")).toMatchObject({
			kind: "started",
		});
		expect(server.killed).toEqual([]);

		const fresh = wired(undefined, { earlier: [LEFT] });
		expect(await fresh.launch(profile("codex"), "Codex 1")).toMatchObject({
			kind: "started",
		});
		expect(fresh.server.killed).toEqual([]);
	});

	it("does not start beside one that could not be ended, and says so", async () => {
		const warned = vi
			.spyOn(console, "warn")
			.mockImplementation(() => undefined);
		const { launch, server, spawn } = wired(undefined, { earlier: [LEFT] });
		server.kill = () => Promise.reject(new Error("the server is gone"));

		const result = await launch(resuming, "Codex 1");

		expect(result).toMatchObject({ kind: "failed" });
		const reason = result.kind === "failed" ? result.reason : undefined;
		expect(reason?.message).toContain(LEFT);
		expect(reason?.message).toContain("the server is gone");
		expect(reason?.shown).toContain("終了できなかったため、再開しませんでした");
		expect(spawn).not.toHaveBeenCalled();
		warned.mockRestore();
	});
});

describe("launching a bare Claude Agent", () => {
	it("runs it with the bare flags and none of DevHub's additions: no charter, no skill, no link instructions, no trust asked", async () => {
		const charters = makeTempDir("devhub-charters-");
		const check = vi.fn(() =>
			Promise.reject(new Error("a bare session asks no trust")),
		);
		const { launch, spawn } = wired(undefined, {
			check,
			orchestratorSkill: {
				root: charters,
				skillFile: join(charters, "SKILL.md"),
				cli: join(charters, "devhub"),
				charterDirectory: charters,
			},
		});
		const bare = AgentProfile.create(
			agentProfileId("quick"),
			"Quick",
			"claude",
			"claude",
			["--model", "haiku"],
			new Map(),
			undefined,
			new Map(),
			true,
		);
		const result = await launch(bare, "quick_text");
		expect(result).toMatchObject({ kind: "started" });
		expect(check).not.toHaveBeenCalled();
		const directory = `${HOME}/.devhub/agents-0123456789ab/${AGENT}`;
		expect(spawn).toHaveBeenCalledWith(
			expect.objectContaining({
				command: {
					file: "/bin/sh",
					args: [
						"-c",
						HOST_SCRIPT,
						HOST_NAME,
						directory,
						"claude",
						"--model",
						"haiku",
						...CLAUDE_BARE_FLAGS,
						...CLAUDE_STRUCTURED_FLAGS,
					],
					env: { [NO_SCHEDULES_VARIABLE]: "1", [SESSION_STATE_VARIABLE]: "1" },
				},
			}),
			expect.anything(),
		);
	});
});

describe("an Agent whose profile names secrets", () => {
	const withSecret = (kind: AgentProfileKind) =>
		AgentProfile.create(
			agentProfileId(kind),
			"Keyed",
			kind,
			kind,
			[],
			new Map(),
			undefined,
			new Map([["OPENAI_API_KEY", "devhub://local/openai-key"]]),
		);
	const VALUE = "sk-never-in-a-command";
	const resolverOf = (value: string | undefined) =>
		new SecretResolver({
			store: {
				label: "file",
				get: () => Promise.resolve(value),
				whyAbsent: () => Promise.resolve(undefined),
				has: () => Promise.resolve(value !== undefined),
			},
			// No `op` here: 1Password is refused as missing, never run.
			op: new OpSource({
				program: () =>
					Promise.resolve({
						kind: "unavailable",
						configured: "op",
						lookup: { kind: "path", directories: [] },
					}),
			}),
			rememberUntilQuit: () => [],
		});
	const placed = `${HOME}/.devhub/secrets/${AGENT}.OPENAI_API_KEY`;
	beforeEach(() => {
		installSecretResolver(resolverOf(VALUE));
	});
	afterEach(() => {
		installSecretResolver(undefined);
	});

	it("starts the person's own command with where each was placed for it, never a value", async () => {
		const { launch, spawn } = wired();
		const result = await launch(withSecret("custom"), "Keyed 1");
		expect(result).toMatchObject({ kind: "started" });
		const command = (spawn.mock.calls[0] as unknown as [PtySpec])[0].command;
		expect(command).toMatchObject({
			secrets: { OPENAI_API_KEY: placed },
		});
		expect(JSON.stringify(command)).not.toContain(VALUE);
	});

	it("starts a Claude Agent whose host reads each where it is, before each start of its CLI", async () => {
		const { launch, spawn } = wired();
		const result = await launch(withSecret("claude"), "Keyed 1");
		expect(result).toMatchObject({ kind: "started" });
		const command = (spawn.mock.calls[0] as unknown as [PtySpec])[0]
			.command as {
			readonly env: Readonly<Record<string, string>>;
		};
		expect(command.env.DEVHUB_SECRET_READER).toContain(placed);
		expect(command.env.DEVHUB_SECRET_READER).toContain("OPENAI_API_KEY");
		expect(JSON.stringify(command)).not.toContain(VALUE);
	});

	it("is not started when one is not in the store, saying which and where it is registered", async () => {
		installSecretResolver(resolverOf(undefined));
		const { launch, spawn } = wired();
		const result = await launch(withSecret("codex"), "Keyed 1");
		// The reference beside the words: what the window offers to register.
		expect(result).toMatchObject({
			kind: "failed",
			code: "agent_profile_unavailable",
			secret: "devhub://local/openai-key",
		});
		expect(JSON.stringify(result)).toContain(SECRETS_PAGE);
		expect(spawn).not.toHaveBeenCalled();
	});

	it("is not started without them before DevHub can resolve them", async () => {
		installSecretResolver(undefined);
		const { launch, spawn } = wired();
		const result = await launch(withSecret("codex"), "Keyed 1");
		expect(result).toMatchObject({ kind: "failed" });
		expect(JSON.stringify(result)).toContain(
			"シークレットを読む仕組みがまだ用意されていない",
		);
		expect(spawn).not.toHaveBeenCalled();
	});

	it("is not started with a key given as plain text in its env", async () => {
		const { launch, spawn } = wired();
		const result = await launch(
			AgentProfile.create(
				agentProfileId("codex"),
				"Keyed",
				"codex",
				"codex",
				[],
				new Map([["OPENAI_API_KEY", VALUE]]),
				undefined,
				new Map(),
			),
			"Keyed 1",
		);
		expect(result).toMatchObject({ kind: "failed" });
		expect(JSON.stringify(result)).toContain("OPENAI_API_KEY");
		expect(spawn).not.toHaveBeenCalled();
	});
});

describe("trust before a GUI Agent's CLI runs", () => {
	it("asks for it by the name the person sees it under, not its id", async () => {
		const check = vi.fn(() =>
			Promise.resolve({
				servers: [],
				leftOut: [],
				programsOff: [],
				keepOut: [],
				projectRoot: "/srv/api",
			}),
		);
		const { launch } = wired(undefined, { check });
		await launch(profile("claude"), "API 500 investigation");
		const asker = (check.mock.calls[0] as unknown as unknown[])[3];
		expect(asker).toMatchObject({ name: "API 500 investigation" });
	});

	it("starts nothing when the person did not trust the folder", async () => {
		const { launch, spawn } = wired(undefined, {
			check: () =>
				Promise.reject(
					new FolderTrustRefused(
						"the repository /srv/api is not trusted, so no Agent was started in /srv/api.",
					),
				),
		});
		const result = await launch(profile("claude"), "Claude 1");
		expect(result).toMatchObject({ kind: "failed" });
		expect(JSON.stringify(result)).toContain("is not trusted");
		expect(spawn).not.toHaveBeenCalled();
	});

	it("starts Claude without the servers left out, and says which", async () => {
		const reported: Wording[] = [];
		const docs = {
			name: "docs",
			file: "/srv/api/.mcp.json",
			identity: {
				transport: "stdio" as const,
				command: "npx",
				args: ["-y", "@acme/docs"],
			},
		};
		const { launch, spawn } = wired(undefined, {
			check: () =>
				Promise.resolve({
					servers: [docs],
					leftOut: [docs],
					programsOff: [],
					keepOut: [],
					projectRoot: "/srv/api",
				}),
			report: (said) => reported.push(said),
		});
		await launch(profile("claude"), "Claude 1");
		const args = (
			spawn.mock.calls[0] as unknown as [{ command: { args: string[] } }]
		)[0].command.args;
		expect(args).toContain('{"disabledMcpjsonServers":["docs"]}');
		// A fact to know, naming the Agent; which servers is under it.
		expect(reported).toEqual([
			{
				level: "info",
				summary: expect.stringMatching(
					/は、信頼されていない MCP サーバーを使わずに起動します。$/,
				) as unknown,
				detail: expect.stringContaining("docs（npx -y @acme/docs）") as unknown,
			},
		]);
	});
});

describe("launching a Codex Agent", () => {
	it("runs codex's app-server under the host, after the profile's own arguments", async () => {
		const { launch, spawn, makeDirectory } = wired();

		const result = await launch(profile("codex"), "Claude 1");

		expect(result).toMatchObject({ kind: "started" });
		const codex = withCommandEnvironment({
			file: "codex",
			args: [
				"--model",
				"opus",
				// Trusted before the CLI runs: the session starts it.
				"-c",
				'projects={"/srv/api"={trust_level="trusted"}}',
				"app-server",
			],
			env: {},
		});
		const directory = `${HOME}/.devhub/agents-0123456789ab/${AGENT}`;
		expect(makeDirectory).toHaveBeenCalledWith(directory);
		expect(spawn).toHaveBeenCalledWith(
			expect.objectContaining({
				command: {
					file: "/bin/sh",
					args: [
						"-c",
						HOST_SCRIPT,
						HOST_NAME,
						directory,
						codex.file,
						...codex.args,
					],
					env: { EXAMPLE: "1" },
				},
			}),
			expect.anything(),
		);
	});
});

describe("an Agent that runs the person's own command", () => {
	it("runs it as it is, with no directory and nothing added", async () => {
		const { launch, spawn, makeDirectory } = wired();

		const result = await launch(profile("custom"), "Mine 1");

		expect(result).toMatchObject({ kind: "started" });
		expect(spawn).toHaveBeenCalledWith(
			expect.objectContaining({
				command: {
					file: "custom",
					args: ["--model", "opus"],
					env: { EXAMPLE: "1" },
				},
			}),
			expect.anything(),
		);
		expect(makeDirectory).not.toHaveBeenCalled();
	});

	it("is of unknown state, says its terminal's title, and is refused what would be queued for it", async () => {
		const setup = wired();
		addRunningAgent(
			setup.model,
			WORKSPACE,
			AGENT,
			AgentProfile.create(
				agentProfileId("mine"),
				"Mine",
				"custom",
				"/opt/bin/mine",
				[],
				new Map(),
			),
		);
		setup.server.show(AGENT, "❯ ", " Building the site ");
		const refused = () => {
			try {
				setup.wiring.adapter.queueInjection({
					agentId: AGENT,
					text: "hello",
					origin: "command",
				});
			} catch (failure: unknown) {
				return failureLine(errorWire(failure));
			}
			return "queued";
		};
		expect(refused()).toMatch(
			/^「.+」には送れません: .*ターミナルに直接入力します.*何も送っていません。$/u,
		);

		const answer = await setup.wiring.adapter.reconcile(THIS_MACHINE);

		expect(answer.exited).toEqual([]);
		expect(answer.observations).toEqual([
			expect.objectContaining({
				agentId: AGENT,
				status: "unknown",
				activity: "Building the site",
				failure: undefined,
				injection: expect.objectContaining({ queued: 0 }),
			}),
		]);
		expect(setup.server.typed).toEqual([]);
	});

	it("is started again from the beginning in the terminal it has", async () => {
		const { model, wiring, spawn, respawn } = wired();
		addRunningAgent(
			model,
			WORKSPACE,
			AGENT,
			AgentProfile.create(
				agentProfileId("mine"),
				"Mine",
				"custom",
				"/opt/bin/mine",
				["--fast"],
				new Map(),
			),
		);

		await wiring.restart(AGENT);

		expect(spawn).not.toHaveBeenCalled();
		expect(respawn).toHaveBeenCalledWith(
			expect.objectContaining({
				id: AGENT,
				root: "/srv/api",
				command: { file: "/opt/bin/mine", args: ["--fast"], env: {} },
			}),
			expect.anything(),
		);
	});

	it("has no word for a terminal its command never named", async () => {
		const setup = wired();
		addRunningAgent(
			setup.model,
			WORKSPACE,
			AGENT,
			AgentProfile.create(
				agentProfileId("mine"),
				"Mine",
				"custom",
				"/opt/bin/mine",
				[],
				new Map(),
			),
		);
		const answer = await setup.wiring.adapter.reconcile(THIS_MACHINE);
		expect(answer.observations[0]?.activity).toBeUndefined();
	});
});

/**
 * An Agent of a CLI with a conversation view whose PTY an earlier DevHub
 * started as the CLI's own screen (`takeOver`): `wired`'s PTY is marked so.
 */
describe("an Agent an earlier DevHub ran in a terminal", () => {
	function restored(
		kind: AgentProfileKind,
		more: Parameters<typeof wired>[1] = {},
	) {
		const setup = wired(undefined, more);
		addRunningAgent(setup.model, WORKSPACE, AGENT, profile(kind));
		return setup;
	}
	/** One round, and what it set going. */
	const round = async (setup: ReturnType<typeof wired>) => {
		const answer = await setup.wiring.adapter.reconcile(THIS_MACHINE);
		for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
		return answer;
	};
	const failureOf = (answer: Awaited<ReturnType<typeof round>>) =>
		answer.observations.map((one) => one.failure);

	it("is started again as a conversation in its own PTY, on the session its CLI is in", async () => {
		vi.mocked(terminalSession).mockResolvedValueOnce(sessionId("T-now"));
		const setup = restored("codex");

		const answer = await round(setup);

		expect(answer).toEqual({ observations: [], exited: [] });
		await vi.waitFor(() => {
			expect(setup.respawn).toHaveBeenCalledTimes(1);
		});
		const [spec] = setup.respawn.mock.calls[0]!;
		expect(spec.id).toBe(AGENT);
		expect(spec.owner).toEqual({ kind: "agent-host", agentId: AGENT });
		expect(spec.command?.args).toContain(HOST_NAME);
		expect(setup.spawn).not.toHaveBeenCalled();
		// Its own from now on, so a later start names the same thread.
		expect(setup.model.agent(AGENT)?.profile.args).toEqual([
			"--model",
			"opus",
			"resume",
			"T-now",
		]);
	});

	it("keeps its CLI running and says why when the session cannot be told, and Retry tries again", async () => {
		vi.mocked(terminalSession)
			.mockRejectedValueOnce(new SessionNotResumable("まだスレッドがない"))
			.mockResolvedValueOnce(sessionId("T-now"));
		const setup = restored("codex");
		await round(setup);

		const [failure] = failureOf(await round(setup));
		expect(failure).toEqual({
			code: "conversation_not_moved",
			reason: bothRead("このセッションを続けられません。まだスレッドがない"),
		});
		expect(setup.respawn).not.toHaveBeenCalled();
		expect(setup.server.killed).toEqual([]);
		await expect(setup.wiring.conversations.of(AGENT)).rejects.toThrow(
			/まだ会話の表示に移せていません.*再試行/u,
		);

		setup.wiring.retryStart(AGENT);
		await vi.waitFor(() => {
			expect(setup.respawn).toHaveBeenCalledTimes(1);
		});
	});

	it("goes on with the session on record once its CLI has exited", async () => {
		vi.mocked(terminalSession).mockRejectedValueOnce(
			new SessionNotResumable("no Codex runs in the pane"),
		);
		const setup = restored("codex", { recordedSession: sessionId("T-kept") });
		await round(setup);
		await vi.waitFor(() => {
			expect(setup.respawn).toHaveBeenCalledTimes(1);
		});
		expect(setup.model.agent(AGENT)?.profile.args).toContain("T-kept");
	});

	it("says so of a CLI whose conversation cannot be handed over, and closing it ends the CLI", async () => {
		const setup = restored("cursor");
		await round(setup);
		const [failure] = failureOf(await round(setup));
		expect(failure?.code).toBe("conversation_not_moved");
		expect(failure?.reason?.shown).toMatch(/引き継ぐ方法がありません/u);

		await setup.wiring.adapter.close(AGENT);
		expect(setup.server.killed).toEqual([AGENT]);
	});

	it("leaves a host's PTY from before PTYs said what they run as it is", async () => {
		vi.mocked(terminalSession).mockClear();
		const setup = restored("codex", { hostFiles: true });
		await round(setup);
		expect(vi.mocked(terminalSession)).not.toHaveBeenCalled();
		expect(setup.respawn).not.toHaveBeenCalled();
	});
});

/**
 * The shell Claude Code runs in (`runtime/agentShell.ts`): DevHub's bash,
 * asked of the Agent's machine, and what it answers goes into that Agent's
 * environment and nobody else's.
 */
describe("a Claude Agent runs on DevHub's bash", () => {
	// The host's environment is the session's, and survives the CLI being
	// started again (`RESTART_SCRIPT`), so this is the one place it is set.
	it("runs its host on DevHub's bash", async () => {
		const { launch, spawn } = wired(() => Promise.resolve(ON_DELIVERED_BASH));

		await launch(profile("claude"), "Claude 1");

		expect(spawn).toHaveBeenCalledWith(
			expect.objectContaining({
				command: expect.objectContaining({
					file: "/bin/sh",
					env: {
						...ON_DELIVERED_BASH,
						EXAMPLE: "1",
						[NO_SCHEDULES_VARIABLE]: "1",
						[SESSION_STATE_VARIABLE]: "1",
					},
				}),
			}),
			expect.anything(),
		);
	});

	// A profile that names its own shell has said which it wants.
	it("leaves a shell the profile states itself alone", async () => {
		const { launch, spawn } = wired(() => Promise.resolve(ON_DELIVERED_BASH));
		const own = AgentProfile.create(
			agentProfileId("claude"),
			"Claude",
			"claude",
			"claude",
			[],
			new Map([["CLAUDE_CODE_SHELL", "/opt/bin/bash"]]),
		);

		await launch(own, "Claude 1");

		expect(spawn).toHaveBeenCalledWith(
			expect.objectContaining({
				command: expect.objectContaining({
					env: {
						CLAUDE_CODE_SHELL: "/opt/bin/bash",
						[NO_SCHEDULES_VARIABLE]: "1",
						[SESSION_STATE_VARIABLE]: "1",
					},
				}),
			}),
			expect.anything(),
		);
	});

	// DevHub's sentence, not Claude Code's "No suitable shell found" from
	// inside a session that then ends: nothing is launched at all.
	it("does not start, and says why in DevHub's words, when there is no shell to be had", async () => {
		const refusal =
			"Claude Code needs bash or zsh on nas, and nas has neither (busybox sh is not enough).";
		const { launch, spawn } = wired(() =>
			Promise.reject(
				new Refusal(refusal, "Claude Code を起動するシェルがありません。"),
			),
		);

		const result = await launch(profile("claude"), "Claude 1");

		expect(result).toMatchObject({ kind: "failed" });
		const reason = result.kind === "failed" ? result.reason : undefined;
		expect(reason?.message).toContain(refusal);
		expect(reason?.shown).toBe("Claude Code を起動するシェルがありません。");
		expect(spawn).not.toHaveBeenCalled();
	});

	// Only Claude Code asks for a particular shell.
	it("does not ask about a shell for a Codex Agent", async () => {
		const { launch, askedForShell } = wired(() =>
			Promise.reject(new Error("not asked")),
		);

		const result = await launch(profile("codex"), "Claude 1");

		expect(result).toMatchObject({ kind: "started" });
		expect(askedForShell).not.toHaveBeenCalled();
	});
});
