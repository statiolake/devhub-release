/**
 * Launching an Agent as a terminal or as a GUI.
 *
 * The two differ at launch in one place: the session command. A GUI Agent's
 * session runs its CLI in structured mode under the host, with the host's
 * files in a directory made for it first; everything else about the session
 * is the terminal's. Only Claude and Codex can be GUI Agents at all; the
 * domain refuses a GUI presentation to any other kind before it gets here.
 */

import { FolderTrustRefused, type TrustOutcome } from "../agent/folderTrust.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppModel } from "../../model/appModel.js";
import {
	AgentProfile,
	agentId,
	agentProfileId,
	displayPath,
	Workspace,
	workspaceId,
	workspaceLocation,
	type AgentProfileKind,
} from "../../model/domain.js";
import { CLAUDE_STRUCTURED_FLAGS } from "../agent/conversation/claude/argv.js";
import { CLAUDE_BARE_FLAGS } from "../agent/conversation/bare.js";
import { guiAgentInstructions } from "../agent/conversation/linkInstructions.js";
import { HOST_NAME, HOST_SCRIPT } from "../agent/conversation/hostScript.js";
import type { Runtime } from "../runtime/runtime.js";
import { join } from "node:path";
import { installSecretResolver } from "../secrets/secretLaunch.js";
import { SecretResolver } from "../secrets/resolver.js";
import type { OrchestratorLaunchSkill } from "../orchestrator/orchestratorSkill.js";
import { FakePtyServer } from "../pty/fakePtyServer.js";
import type { PtySpec } from "../pty/ptyServer.js";
import { agents } from "./adapters.js";
import {
	memoryRecords,
	AGENTS_OFF,
} from "../agent/conversation/limitResumeTestKit.js";
import { wireAgents, type AgentSaid } from "./agentWiring.js";
import { SessionNotResumable } from "../agent/conversation/failures.js";
import { terminalSession } from "../agent/conversation/resume.js";
import { makeTempDir } from "../../model/testTemp.js";
import { OpSource } from "../secrets/sources/op.js";

// Which session a terminal Agent is in is read from its pane's processes
// (`resume.test.ts` covers that); a restart only asks.
vi.mock(import("../agent/conversation/resume.js"), async (original) => ({
	...(await original()),
	terminalSession: vi.fn(),
}));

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
		readonly report?: (said: AgentSaid) => void;
		readonly orchestratorSkill?: OrchestratorLaunchSkill;
		readonly recordedSession?: string;
	} = {},
) {
	const model = new AppModel(
		new Workspace(
			WORKSPACE,
			workspaceLocation({ kind: "local", path: "/srv/api" }),
			displayPath("/srv/api"),
		),
	);
	const spawn = vi.fn((_spec: PtySpec, _cancel?: unknown) => Promise.resolve());
	const respawn = vi.fn((_spec: PtySpec, _cancel?: unknown) =>
		Promise.resolve(),
	);
	// The machine's PTY server: the Agent a restart finds runs as pid 4242.
	const server = new FakePtyServer(4242);
	void server.spawn({
		id: AGENT,
		owner: { kind: "agent", agentId: AGENT },
		workspaceId: WORKSPACE,
		root: "/srv/api",
		keepAfterExit: false,
	});
	server.spawn = spawn;
	server.respawn = respawn;
	const makeDirectory = vi.fn(() => Promise.resolve());
	const askedForShell = vi.fn(claudeShell);
	const wiring = wireAgents({
		ptys: () => Promise.resolve(server),
		model: () => model,
		machineOf: () => "local",
		machineRuntime: () =>
			({
				id: "local",
				home: () => Promise.resolve(HOME),
				makeDirectory,
				claudeShell: askedForShell,
				where: "",
				// A placement (`placeSecret`) answers where it put the file.
				exec: (request: { readonly argv: readonly string[] }) =>
					Promise.resolve({
						code: 0,
						signal: null,
						stdout: Buffer.from(
							`${HOME}/.devhub/secrets/${request.argv[4] ?? ""}\n`,
						),
						stderr: Buffer.alloc(0),
					}),
			}) as unknown as Runtime,
		report:
			trust.report ??
			(() => {
				throw new Error("nothing ended in these tests");
			}),
		clientVersion: "0.0.0-test",
		profileTag: "0123456789ab",
		...(trust.orchestratorSkill === undefined
			? {}
			: { orchestratorSkill: () => trust.orchestratorSkill }),
		recordedSession: () => trust.recordedSession,
		settings: AGENTS_OFF,
		limitResumes: memoryRecords(),
		heldMessages: memoryRecords(),
		injections: memoryRecords(),
		folderTrust: {
			check:
				trust.check ??
				(() =>
					Promise.resolve({
						servers: [],
						leftOut: [],
						projectRoot: "/srv/api",
					})),
		},
	});
	const adapter = agents();
	if (!adapter) throw new Error("the Agent adapter was not registered");
	return {
		adapter,
		wiring,
		model,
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
		"gui",
	);
}

describe("launching a GUI Claude Agent", () => {
	it("runs claude in structured mode under the host, in a directory made for it first", async () => {
		const { adapter, spawn, makeDirectory } = wired();

		const result = await adapter.launch(
			WORKSPACE,
			AGENT,
			profile("claude"),
			"gui",
			"/srv/api",
			"Claude 1",
		);

		expect(result).toEqual({ kind: "started" });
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
						"--append-system-prompt",
						guiAgentInstructions(undefined),
					],
					env: { EXAMPLE: "1" },
				},
			}),
			expect.anything(),
		);
	});
});

describe("launching a bare GUI Claude Agent", () => {
	it("runs it with the bare flags and none of DevHub's additions: no charter, no skill, no link instructions, no trust asked", async () => {
		const charters = makeTempDir("devhub-charters-");
		const check = vi.fn(() =>
			Promise.reject(new Error("a bare session asks no trust")),
		);
		const { adapter, spawn } = wired(undefined, {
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
			"gui",
			undefined,
			new Map(),
			true,
		);
		const result = await adapter.launch(
			WORKSPACE,
			AGENT,
			bare,
			"gui",
			"/srv/api",
			"quick_text",
		);
		expect(result).toEqual({ kind: "started" });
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
					env: {},
				},
			}),
			expect.anything(),
		);
	});

	it("is refused as a terminal Agent", async () => {
		const { adapter, spawn } = wired();
		const bare = AgentProfile.create(
			agentProfileId("quick"),
			"Quick",
			"claude",
			"claude",
			[],
			new Map(),
			"gui",
			undefined,
			new Map(),
			true,
		);
		const result = await adapter.launch(
			WORKSPACE,
			AGENT,
			bare,
			"tui",
			"/srv/api",
			"quick_text",
		);
		expect(result).toMatchObject({ kind: "failed" });
		expect(JSON.stringify(result)).toContain("bare profile");
		expect(spawn).not.toHaveBeenCalled();
	});
});

describe("an Agent whose profile names secrets", () => {
	const withSecret = (kind: AgentProfileKind, presentation: "gui" | "tui") =>
		AgentProfile.create(
			agentProfileId(kind),
			"Keyed",
			kind,
			kind,
			[],
			new Map(),
			presentation,
			undefined,
			new Map([["OPENAI_API_KEY", "devhub://local/openai-key"]]),
		);
	const VALUE = "sk-never-in-a-command";
	const resolverOf = (value: string | undefined) =>
		new SecretResolver({
			store: {
				label: "file",
				get: () => Promise.resolve(value),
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

	it("starts a codex tui Agent with where each was placed for it, never a value", async () => {
		const { adapter, spawn } = wired();
		const result = await adapter.launch(
			WORKSPACE,
			AGENT,
			withSecret("codex", "tui"),
			"tui",
			"/srv/api",
			"Keyed 1",
		);
		expect(result).toEqual({ kind: "started" });
		const command = (spawn.mock.calls[0] as unknown as [PtySpec])[0].command;
		expect(command).toMatchObject({
			secrets: { OPENAI_API_KEY: placed },
		});
		expect(JSON.stringify(command)).not.toContain(VALUE);
	});

	it("starts a claude gui Agent whose host reads each where it is, before each start of its CLI", async () => {
		const { adapter, spawn } = wired();
		const result = await adapter.launch(
			WORKSPACE,
			AGENT,
			withSecret("claude", "gui"),
			"gui",
			"/srv/api",
			"Keyed 1",
		);
		expect(result).toEqual({ kind: "started" });
		const command = (spawn.mock.calls[0] as unknown as [PtySpec])[0]
			.command as {
			readonly env: Readonly<Record<string, string>>;
		};
		expect(command.env.DEVHUB_SECRET_READER).toContain(placed);
		expect(command.env.DEVHUB_SECRET_READER).toContain("OPENAI_API_KEY");
		expect(JSON.stringify(command)).not.toContain(VALUE);
	});

	it("is not started when one is not in the store, saying which and how to put it in", async () => {
		installSecretResolver(resolverOf(undefined));
		const { adapter, spawn } = wired();
		const result = await adapter.launch(
			WORKSPACE,
			AGENT,
			withSecret("codex", "tui"),
			"tui",
			"/srv/api",
			"Keyed 1",
		);
		expect(result).toMatchObject({ kind: "failed" });
		expect(JSON.stringify(result)).toContain(
			"devhub://local/openai-key は DevHub の保存先 (file) にないため",
		);
		expect(spawn).not.toHaveBeenCalled();
	});

	it("is not started without them before DevHub can resolve them", async () => {
		installSecretResolver(undefined);
		const { adapter, spawn } = wired();
		const result = await adapter.launch(
			WORKSPACE,
			AGENT,
			withSecret("codex", "tui"),
			"tui",
			"/srv/api",
			"Keyed 1",
		);
		expect(result).toMatchObject({ kind: "failed" });
		expect(JSON.stringify(result)).toContain(
			"シークレットを読む仕組みがまだ用意されていない",
		);
		expect(spawn).not.toHaveBeenCalled();
	});

	it("is not started with a key given as plain text in its env", async () => {
		const { adapter, spawn } = wired();
		const result = await adapter.launch(
			WORKSPACE,
			AGENT,
			AgentProfile.create(
				agentProfileId("codex"),
				"Keyed",
				"codex",
				"codex",
				[],
				new Map([["OPENAI_API_KEY", VALUE]]),
				"tui",
				undefined,
				new Map(),
			),
			"tui",
			"/srv/api",
			"Keyed 1",
		);
		expect(result).toMatchObject({ kind: "failed" });
		expect(JSON.stringify(result)).toContain("OPENAI_API_KEY");
		expect(spawn).not.toHaveBeenCalled();
	});
});

describe("trust before a GUI Agent's CLI runs", () => {
	it("asks for it by the name the launch gives it, not its id: it is not in the model yet", async () => {
		const check = vi.fn(() =>
			Promise.resolve({ servers: [], leftOut: [], projectRoot: "/srv/api" }),
		);
		const { adapter, model } = wired(undefined, { check });
		expect(model.agent(AGENT)).toBeUndefined();
		await adapter.launch(
			WORKSPACE,
			AGENT,
			profile("claude"),
			"gui",
			"/srv/api",
			"API 500 investigation",
		);
		const requester = (check.mock.calls[0] as unknown as unknown[])[3];
		expect(requester).toBe("API 500 investigation");
	});

	it("starts nothing when the person did not trust the folder", async () => {
		const { adapter, spawn } = wired(undefined, {
			check: () =>
				Promise.reject(
					new FolderTrustRefused(
						"the repository /srv/api is not trusted, so no Agent was started in /srv/api.",
					),
				),
		});
		const result = await adapter.launch(
			WORKSPACE,
			AGENT,
			profile("claude"),
			"gui",
			"/srv/api",
			"Claude 1",
		);
		expect(result).toMatchObject({ kind: "failed" });
		expect(JSON.stringify(result)).toContain("is not trusted");
		expect(spawn).not.toHaveBeenCalled();
	});

	it("starts Claude without the servers left out, and says which", async () => {
		const reported: AgentSaid[] = [];
		const docs = {
			name: "docs",
			file: "/srv/api/.mcp.json",
			identity: {
				transport: "stdio" as const,
				command: "npx",
				args: ["-y", "@acme/docs"],
			},
		};
		const { adapter, spawn } = wired(undefined, {
			check: () =>
				Promise.resolve({
					servers: [docs],
					leftOut: [docs],
					projectRoot: "/srv/api",
				}),
			report: (said) => reported.push(said),
		});
		await adapter.launch(
			WORKSPACE,
			AGENT,
			profile("claude"),
			"gui",
			"/srv/api",
			"Claude 1",
		);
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
				detail: expect.stringContaining("docs (npx -y @acme/docs)") as unknown,
			},
		]);
	});
});

describe("launching a GUI Codex Agent", () => {
	it("runs codex's app-server under the host, after the profile's own arguments", async () => {
		const { adapter, spawn, makeDirectory } = wired();

		const result = await adapter.launch(
			WORKSPACE,
			AGENT,
			profile("codex"),
			"gui",
			"/srv/api",
			"Claude 1",
		);

		expect(result).toEqual({ kind: "started" });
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
						"codex",
						"--model",
						"opus",
						// Trusted before the CLI runs: the session starts it.
						"-c",
						'projects={"/srv/api"={trust_level="trusted"}}',
						"app-server",
					],
					env: { EXAMPLE: "1" },
				},
			}),
			expect.anything(),
		);
	});
});

describe("launching a terminal Agent", () => {
	// A terminal Agent is its CLI as the profile says, nothing added: DevHub
	// gives the person's Claude no hook, settings or directory of its own (the
	// session it is in is Claude's own record, `terminalSession`).
	it.each(["claude", "codex"] as const)(
		"runs a terminal %s's own command as it is, with no directory",
		async (kind) => {
			const { adapter, spawn, makeDirectory } = wired();

			const result = await adapter.launch(
				WORKSPACE,
				AGENT,
				profile(kind),
				"tui",
				"/srv/api",
				"Claude 1",
			);

			expect(result).toEqual({ kind: "started" });
			expect(spawn).toHaveBeenCalledWith(
				expect.objectContaining({
					command: {
						file: kind,
						args: ["--model", "opus"],
						env: { EXAMPLE: "1" },
					},
				}),
				expect.anything(),
			);
			expect(makeDirectory).not.toHaveBeenCalled();
		},
	);
});

describe("restarting a terminal Agent", () => {
	function terminalAgent(
		kind: "claude" | "codex",
		args: readonly string[],
		recordedSession?: string,
	) {
		const setup = wired(
			undefined,
			recordedSession === undefined ? {} : { recordedSession },
		);
		setup.model.addAgent(
			WORKSPACE,
			AGENT,
			AgentProfile.create(
				agentProfileId(kind),
				kind === "claude" ? "Claude" : "Codex",
				kind,
				`/opt/bin/${kind}`,
				args,
				new Map([["EXAMPLE", "1"]]),
			),
			"tui",
		);
		return setup;
	}

	// The pane is respawned with what a launch of the profile runs, on the
	// session the CLI is in now — whichever session it was launched on, or
	// a profile's own `--continue`, gives way to it.
	it.each([
		[
			"claude",
			["--model", "opus", "--resume", "first"],
			"S-now",
			["--model", "opus", "--resume", "S-now"],
		],
		[
			"codex",
			["--model", "o3", "resume", "first"],
			"T-now",
			["--model", "o3", "resume", "T-now"],
		],
		["claude", ["--continue"], "S-now", ["--resume", "S-now"]],
	] as const)(
		"starts a terminal %s again in its own pane, resuming its session",
		async (kind, args, session, expected) => {
			vi.mocked(terminalSession).mockResolvedValueOnce(session);
			const { wiring, respawn, spawn } = terminalAgent(kind, args);

			await wiring.restartTerminal(AGENT);

			expect(vi.mocked(terminalSession)).toHaveBeenLastCalledWith(
				expect.anything(),
				expect.objectContaining({ kind }),
				4242,
				"auto",
				expect.any(String),
			);
			expect(respawn).toHaveBeenCalledWith(
				expect.objectContaining({
					id: AGENT,
					workspaceId: WORKSPACE,
					root: "/srv/api",
					command: {
						file: `/opt/bin/${kind}`,
						args: expected,
						env: { EXAMPLE: "1" },
					},
				}),
				expect.anything(),
			);
			expect(spawn).not.toHaveBeenCalled();
		},
	);

	it("is refused, and nothing is killed, when the profile's own prompt file cannot be read for the orchestrator's charter", async () => {
		const charters = makeTempDir("devhub-charters-");
		const absent = join(charters, "absent-prompt.md");
		const skill: OrchestratorLaunchSkill = {
			root: charters,
			skillFile: join(charters, "SKILL.md"),
			cli: join(charters, "devhub"),
			charterDirectory: charters,
		};
		const setup = wired(undefined, { orchestratorSkill: skill });
		const profile = AgentProfile.create(
			agentProfileId("claude"),
			"Claude",
			"claude",
			"/opt/bin/claude",
			["--append-system-prompt-file", absent],
			new Map(),
		);
		const launched = await setup.adapter.launch(
			WORKSPACE,
			AGENT,
			profile,
			"tui",
			"/srv/api",
			"Claude 1",
		);
		expect(launched).toMatchObject({ kind: "failed" });
		expect(JSON.stringify(launched)).toContain(
			`--append-system-prompt-file ${absent} could not be read`,
		);
		expect(setup.spawn).not.toHaveBeenCalled();

		setup.model.addAgent(WORKSPACE, AGENT, profile, "tui");
		vi.mocked(terminalSession).mockResolvedValueOnce("S-now");
		await expect(setup.wiring.restartTerminal(AGENT)).rejects.toThrow(
			`--append-system-prompt-file ${absent} could not be read`,
		);
		expect(setup.respawn).not.toHaveBeenCalled();
	});

	it("goes on with the session DevHub has on record once the CLI has exited, as a task's resume does", async () => {
		vi.mocked(terminalSession).mockRejectedValueOnce(
			new SessionNotResumable("no Claude runs in the pane"),
		);
		const { wiring, respawn } = terminalAgent("claude", [], "S-kept");

		await wiring.restartTerminal(AGENT);

		expect(respawn).toHaveBeenCalledWith(
			expect.objectContaining({
				command: expect.objectContaining({
					args: ["--resume", "S-kept"],
				}),
			}),
			expect.anything(),
		);
	});

	it("is refused, and nothing is killed, when the session cannot be told", async () => {
		vi.mocked(terminalSession).mockRejectedValueOnce(
			new SessionNotResumable("no record of it"),
		);
		const { wiring, respawn } = terminalAgent("codex", []);

		await expect(wiring.restartTerminal(AGENT)).rejects.toBeInstanceOf(
			SessionNotResumable,
		);
		expect(respawn).not.toHaveBeenCalled();
	});
});

/**
 * The shell Claude Code runs in (`runtime/agentShell.ts`): DevHub's bash,
 * asked of the Agent's machine, and what it answers goes into that Agent's
 * environment and nobody else's.
 */
describe("a Claude Agent runs on DevHub's bash", () => {
	it("runs a terminal claude on DevHub's bash, for its own process", async () => {
		const { adapter, spawn } = wired(() => Promise.resolve(ON_DELIVERED_BASH));

		const result = await adapter.launch(
			WORKSPACE,
			AGENT,
			profile("claude"),
			"tui",
			"/srv/api",
			"Claude 1",
		);

		expect(result).toEqual({ kind: "started" });
		expect(spawn).toHaveBeenCalledWith(
			expect.objectContaining({
				command: {
					file: "claude",
					args: ["--model", "opus"],
					env: { ...ON_DELIVERED_BASH, EXAMPLE: "1" },
				},
			}),
			expect.anything(),
		);
	});

	// The host's environment is the session's, and survives the CLI being
	// started again (`RESTART_SCRIPT`), so this is the one place it is set.
	it("runs a GUI claude's host on DevHub's bash", async () => {
		const { adapter, spawn } = wired(() => Promise.resolve(ON_DELIVERED_BASH));

		await adapter.launch(
			WORKSPACE,
			AGENT,
			profile("claude"),
			"gui",
			"/srv/api",
			"Claude 1",
		);

		expect(spawn).toHaveBeenCalledWith(
			expect.objectContaining({
				command: expect.objectContaining({
					file: "/bin/sh",
					env: { ...ON_DELIVERED_BASH, EXAMPLE: "1" },
				}),
			}),
			expect.anything(),
		);
	});

	// A profile that names its own shell has said which it wants.
	it("leaves a shell the profile states itself alone", async () => {
		const { adapter, spawn } = wired(() => Promise.resolve(ON_DELIVERED_BASH));
		const own = AgentProfile.create(
			agentProfileId("claude"),
			"Claude",
			"claude",
			"claude",
			[],
			new Map([["CLAUDE_CODE_SHELL", "/opt/bin/bash"]]),
			"tui",
		);

		await adapter.launch(WORKSPACE, AGENT, own, "tui", "/srv/api", "Claude 1");

		expect(spawn).toHaveBeenCalledWith(
			expect.objectContaining({
				command: expect.objectContaining({
					env: { CLAUDE_CODE_SHELL: "/opt/bin/bash" },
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
		const { adapter, spawn } = wired(() => Promise.reject(new Error(refusal)));

		const result = await adapter.launch(
			WORKSPACE,
			AGENT,
			profile("claude"),
			"tui",
			"/srv/api",
			"Claude 1",
		);

		expect(result).toMatchObject({ kind: "failed" });
		expect(result.kind === "failed" ? result.detail : "").toContain(refusal);
		expect(spawn).not.toHaveBeenCalled();
	});

	// Only Claude Code asks for a particular shell.
	it("does not ask about a shell for a Codex Agent", async () => {
		const { adapter, askedForShell } = wired(() =>
			Promise.reject(new Error("not asked")),
		);

		const result = await adapter.launch(
			WORKSPACE,
			AGENT,
			profile("codex"),
			"tui",
			"/srv/api",
			"Claude 1",
		);

		expect(result).toEqual({ kind: "started" });
		expect(askedForShell).not.toHaveBeenCalled();
	});

	it("restarts a terminal claude on DevHub's bash too", async () => {
		vi.mocked(terminalSession).mockResolvedValueOnce("S-now");
		const setup = wired(() => Promise.resolve(ON_DELIVERED_BASH));
		setup.model.addAgent(
			WORKSPACE,
			AGENT,
			AgentProfile.create(
				agentProfileId("claude"),
				"Claude",
				"claude",
				"claude",
				[],
				new Map(),
			),
			"tui",
		);

		await setup.wiring.restartTerminal(AGENT);

		expect(setup.respawn).toHaveBeenCalledWith(
			expect.objectContaining({
				command: expect.objectContaining({ env: ON_DELIVERED_BASH }),
			}),
			expect.anything(),
		);
	});
});
