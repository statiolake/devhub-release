/**
 * What a GUI Agent's CLI is started as, on every road that starts one: its
 * launch, a start again in the host it has (a restart, a wake, another
 * session), a host in that one's place, and the fork that answers a side
 * question. Each road's program, environment, secrets and the order of what
 * is asked on the way are said here side by side, for each vendor.
 */

import { anExecResult } from "../runtime/runtime.testKit.js";
import { aTrustOutcome } from "../trust/folderTrust.testKit.js";
import { aPtySpec } from "../pty/ptyServer.testKit.js";
import { COMMAND_ENVIRONMENT_SCRIPT } from "../agent/conversation/codex/commandEnvironment.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppModel } from "../../model/appModel.js";
import {
	AgentProfile,
	type AgentProfileKind,
} from "../../model/agentProfile.js";
import { Workspace } from "../../model/workspace.js";
import {
	agentId,
	agentProfileId,
	workspaceId,
	sessionId,
} from "../../model/ids.js";
import { workspaceLocation } from "../../model/location.js";
import { fakeOf } from "../../model/fake.testKit.js";
import {
	type MachineId,
	THIS_MACHINE,
	sshHostOf,
} from "../../model/machineId.js";
import { guiAgentInstructions } from "../agent/conversation/linkInstructions.js";
import { CLAUDE_BARE_FLAGS } from "../agent/conversation/claude/bare.js";
import { hostOn } from "../agent/conversation/conversationHost.js";
import { onApiKey } from "../agent/conversation/claude/apiKeyStart.js";
import {
	CLAUDE_STRUCTURED_FLAGS,
	SCHEDULE_TOOLS,
} from "../agent/conversation/claude/argv.js";
import { HostLinkFailure } from "../agent/conversation/hostFailure.js";
import { LINK_COMMAND } from "../agent/conversation/hostLink.js";
import {
	HOST_SCRIPT,
	REPLACED,
	SECRET_READER,
} from "../agent/conversation/hostScript.js";
import {
	AGENTS_OFF,
	memoryRecords,
} from "../agent/conversation/limitResume.testKit.js";
import { NO_GOAL_JUDGE } from "../agent/conversation/ports.testKit.js";
import type {
	EngineClient,
	EngineConversation,
} from "../agentEngine/client.js";
import type { ConversationServices } from "../agentEngine/engineAnswers.js";
import { FakePtyServer } from "../pty/fakePtyServer.testKit.js";
import type { PtySpec } from "../pty/ptyServer.js";
import type { Runtime } from "../runtime/runtime.js";
import { installSecretResolver } from "../secrets/secretLaunch.js";
import { SecretValue } from "../secrets/secretValue.js";
import type { TrustOutcome } from "../trust/folderTrust.js";
import { wireAgents } from "./agentWiring.js";

const WORKSPACE = workspaceId("00000000-0000-4000-8000-0000000000d1");
const AGENT = agentId("550e8400-e29b-41d4-a716-4466554400d0");
const HOME = "/home/user";
const ROOT = "/srv/api";
const DIRECTORY = `${HOME}/.devhub/agents-0123456789ab/${AGENT}`;
/** What the journal is told between two CLIs. */
const MARK = ["{}"];
const SESSION = sessionId("0199a213-81c0-7800-8aa1-bbab2a035a53");

/** What is long and said elsewhere, by a name. */
const NAMED: readonly (readonly [string, string])[] = [
	[HOST_SCRIPT, "<host>"],
	[COMMAND_ENVIRONMENT_SCRIPT, "<told to its commands>"],
	...(["agent", "aside"] as const).map(
		(slot) =>
			[
				onApiKey(
					{ file: "claude", args: [], env: {} },
					{ keyFile: `/keys/${slot}` },
				).args[1]!,
				`<key ${slot}>`,
			] as const,
	),
	[CLAUDE_STRUCTURED_FLAGS.join(" "), "<structured>"],
	[CLAUDE_BARE_FLAGS.join(" "), "<bare>"],
	[`--disallowedTools ${SCHEDULE_TOOLS.join(" ")}`, "<no schedules>"],
	[guiAgentInstructions("/skills/bin/devhub"), "<instructions>"],
	[DIRECTORY, "<directory>"],
	[AGENT, "<agent>"],
	[`${HOME}/.devhub/secrets/`, "<secrets>/"],
];
const named = (text: string) =>
	NAMED.reduce((said, [long, name]) => said.replaceAll(long, name), text);

/** An argv as one line, and an environment as one. */
const line = (argv: readonly string[]) => named(argv.join(" "));
const vars = (env: Readonly<Record<string, string>> | undefined) =>
	named(
		Object.entries(env ?? {})
			.map(([name, value]) =>
				name === SECRET_READER ? "<reads its secrets>" : `${name}=${value}`,
			)
			.sort()
			.join(" "),
	);

/** The argv `HostLink.restart` puts on its script's stdin (`argvWords`). */
function argvOf(stdin: string): string[] {
	const lines = stdin.split("\n");
	const argv: string[] = [];
	let at = 1;
	for (let word = 0; word < Number(lines[0]); word += 1) {
		const more = Number(lines[at]) + 1;
		argv.push(lines.slice(at + 1, at + 1 + more).join("\n"));
		at += 1 + more;
	}
	return argv;
}

function profile(
	{ kind, bare, shell, plainKey, sandbox }: With,
	id = "own",
): AgentProfile {
	return AgentProfile.create(
		agentProfileId(id),
		"Own",
		kind,
		`/bin/${id}-${kind}`,
		[
			...(kind === "claude" || kind === "codex" ? ["--model", "m"] : []),
			...(sandbox === undefined ? [] : ["-c", `sandbox_mode=${sandbox}`]),
		],
		new Map([
			["OF", id],
			...(plainKey ? [["API_KEY", "x"] as const] : []),
			...(kind === "opencode"
				? [["OPENCODE_CONFIG_CONTENT", '{"model":"m"}'] as const]
				: []),
			...(kind === "claude" ? [["CLAUDE_CONFIG_DIR", "/own"] as const] : []),
			...(shell === undefined ? [] : [["CLAUDE_CODE_SHELL", shell] as const]),
		]),
		undefined,
		new Map([["OWN_KEY", "devhub://local/own-key"]]),
		bare,
	);
}

interface With {
	readonly kind: AgentProfileKind;
	/** The profile is a bare one, and names a shell itself. */
	readonly bare?: boolean;
	readonly shell?: string;
	readonly machine?: MachineId;
	/** The profile gives a key as plain text. */
	readonly plainKey?: boolean;
	/** The `sandbox_mode` a Codex's arguments name. */
	readonly sandbox?: string;
	/** A server the person left out of the project's. */
	readonly leftOut?: boolean;
	/** The Claude account it is moved to, and that it is on an API key. */
	readonly account?: string;
	readonly api?: boolean;
	/** Its folder holds DevHub's own; whether its Codex has permission profiles. */
	readonly holdsOwn?: { readonly profiles: boolean };
}

/** An Agent over the real wiring; what is asked and started is in `did`. */
function agent(on: With) {
	const { machine = THIS_MACHINE, leftOut, api } = on;
	/** The account it is on, and the one its next start moves it to. */
	let account = on.account;
	let next: string | undefined;
	const did: string[] = [];
	const local = machine === THIS_MACHINE;
	const model = new AppModel(
		new Workspace(
			WORKSPACE,
			workspaceLocation(
				local
					? { kind: "local", path: ROOT }
					: { kind: "ssh", host: sshHostOf(machine)!, path: ROOT },
			),
		),
	);
	const started = (how: string, spec: PtySpec) => {
		did.push(`${how} ${spec.owner.kind}`);
		const { command } = spec;
		if (command === undefined) throw new Error("no command");
		did.push(`argv ${line([command.file, ...command.args])}`);
		did.push(`env ${vars(command.env)}`);
		return Promise.resolve();
	};
	const server = new FakePtyServer();
	const standing = () =>
		new FakePtyServer().spawn.call(
			server,
			aPtySpec({
				id: AGENT,
				owner: { kind: "agent-host", agentId: AGENT },
				workspaceId: WORKSPACE,
				root: ROOT,
			}),
		);
	server.spawn = (spec) => started("spawn", spec);
	server.respawn = (spec) => started("respawn", spec);
	const answer = (stdout: string) => anExecResult({ stdout });
	const runtime = fakeOf<Runtime>("Runtime", {
		id: machine,
		home: async () => HOME,
		makeDirectory: async () => {
			did.push("directory");
		},
		stat: async () => "file",
		environment: async () => ({ MACHINE: "1" }),
		claudeShell: async () => ({ CLAUDE_CODE_SHELL: "/devhub/bash" }),
		names: {},
		exec: async (request: {
			readonly argv: readonly string[];
			readonly stdin?: Buffer;
			readonly env?: Readonly<Record<string, string>>;
		}) => {
			const name = request.argv[3];
			const asked = request.stdin?.toString() ?? "";
			if (asked.includes("config/read")) {
				const profiles = asked.includes("permissionProfile/list");
				const trusted = request.argv.some((arg) => arg.startsWith("projects="));
				did.push(
					`asks Codex${profiles ? "" : " its sandbox"}${trusted ? ", trusted" : ""}`,
				);
				return answer(
					[
						{
							id: 2,
							result: {
								config: {
									sandbox_workspace_write: {
										writable_roots: ["/data"],
										network_access: trusted,
									},
								},
							},
						},
						...(!profiles
							? []
							: on.holdsOwn?.profiles === true
								? [{ id: 3, result: { data: [{ id: "devhub" }] } }]
								: [
										{
											id: 3,
											error: { code: -32600, message: "unknown variant" },
										},
									]),
					]
						.map((one) => `${JSON.stringify(one)}\n`)
						.join(""),
				);
			}
			if (name === "devhub-secret") {
				const file = request.argv[4] ?? "";
				// A slot of its own is random.
				did.push(
					`secret ${file.startsWith(AGENT) ? named(file) : file.replace(/^\w+\./u, "<fresh>.")}`,
				);
				return answer(`${HOME}/.devhub/secrets/${file}\n`);
			}
			if (name === LINK_COMMAND.restart) {
				did.push("in place");
				did.push(
					`argv ${line(argvOf((request.stdin ?? Buffer.alloc(0)).toString()))}`,
				);
				return answer("");
			}
			if (name === LINK_COMMAND.replace) return answer(REPLACED.identified);
			did.push("beside");
			const own = request.argv.indexOf("devhub-secrets") + 1;
			did.push(`argv ${line(request.argv.slice(own))}`);
			did.push(`env ${vars(request.env)}`);
			return answer("");
		},
		ptyPlan: undefined,
		deepestExisting: undefined,
		linkAt: () => Promise.resolve(undefined),
	});
	const outcome: TrustOutcome = aTrustOutcome({
		leftOut: leftOut
			? [
					{
						name: "docs",
						file: `${ROOT}/.mcp.json`,
						identity: { transport: "stdio", command: "npx", args: ["docs"] },
					},
				]
			: [],
		projectRoot: ROOT,
	});
	const apiKey = (slot: string) =>
		api ? { keyFile: `/keys/${slot}` } : undefined;
	const accountEnv = () =>
		account === undefined
			? undefined
			: { CLAUDE_CONFIG_DIR: `/accounts/${account}` };
	let services: ConversationServices | undefined;
	const wiring = wireAgents({
		ptys: async () => server,
		model: () => model,
		machineRuntime: () => runtime,
		report: () => undefined,
		observed: () => undefined,
		clientVersion: "0",
		profileTag: "0123456789ab",
		devhubSkill: async () => ({
			root: "/skills",
			skillFile: "/skills/SKILL.md",
			cli: "/skills/bin/devhub",
		}),
		sshEnvironment: () =>
			local ? { SSH_AUTH_SOCK: "/devhub.sock" } : undefined,
		sessionContext: () => "context",
		startsOnApi: () => {
			did.push("starts on API?");
			return api === true;
		},
		claudeAccount: () => account,
		claudeLaunchEnv: (_agent, id, session) => {
			did.push(`account of ${id} for ${session ?? "a new session"}`);
			account = next ?? account;
			return accountEnv();
		},
		claudeBackend: async () => {
			did.push("backend");
			return apiKey("agent");
		},
		claudeBeside: async () => {
			did.push("beside what it is on");
			return {
				// The accounts are this Mac's (`AgentBilling.claudeBeside`).
				env: local ? accountEnv() : undefined,
				apiKey: apiKey("aside"),
				ended: async () => {
					did.push("ended");
				},
			};
		},
		settings: AGENTS_OFF,
		heldMessages: memoryRecords(),
		goalJudge: NO_GOAL_JUDGE,
		engine: fakeOf<EngineClient>("EngineClient", {
			onGaveUp: () => undefined,
			codexChanged: () => undefined,
			conversation: () =>
				fakeOf<EngineConversation>("EngineConversation", {
					opened: false,
					open: (_spec: unknown, given: ConversationServices) => {
						services = given;
					},
				}),
		}),
		folderTrust: {
			check: async (_runtime, _machine, _root, _asker, start) => {
				did.push("trust");
				if (on.holdsOwn !== undefined && (await start.keepsOut()))
					return { ...outcome, keepOut: [`${ROOT}/.devhub`] };
				return outcome;
			},
		},
	});
	const first = profile(on);
	model.addAgent(WORKSPACE, AGENT, first, undefined, "Agent 1");
	const launch = async () => {
		const result = await wiring.adapter.launch(
			WORKSPACE,
			AGENT,
			first,
			Promise.resolve(
				fakeOf<Workspace>("Workspace", { id: WORKSPACE, root: ROOT }),
			),
			{ step: () => undefined, held: () => undefined },
		);
		expect(result).toMatchObject({ kind: "started" });
		await runs();
	};
	/** It runs: the model and its machine have it. */
	const runs = async () => {
		model.agentLaunched(AGENT, first);
		await standing();
	};
	/** The host as the conversation has it: opened by the engine here, by main elsewhere. */
	const host = async (link?: HostLinkFailure) => {
		await wiring.conversations.of(AGENT);
		const answers = services!;
		if (!local) return answers.host();
		return hostOn(
			fakeOf("HostOnLink", {
				restart: async (cli: {
					readonly file: string;
					readonly args: readonly string[];
				}) => {
					if (link !== undefined) throw link;
					did.push("in place");
					did.push(`argv ${line([cli.file, ...cli.args])}`);
				},
			}),
			answers.cli,
			answers.replaceHost,
		);
	};
	return {
		launch,
		host,
		runs,
		/** Its account is out: its next start moves it to `id`. */
		moveTo: (id: string) => {
			next = id;
		},
		switchTo: (id: string) => model.switchAgentProfile(AGENT, profile(on, id)),
		asides: async () => {
			await wiring.conversations.of(AGENT);
			return services!.asides;
		},
		/** What its adapter is told of a Codex as it opens. */
		codex: async () => {
			await wiring.conversations.of(AGENT);
			return (await services!.prepareHost()).codex;
		},
		/** What was done since the last look. */
		did: () => did.splice(0),
	};
}

/** A session picked as each vendor's restart picks it. */
const ON_SESSION: Partial<Record<AgentProfileKind, readonly string[]>> = {
	claude: ["--resume", SESSION],
	codex: ["resume", SESSION],
	opencode: ["--session", SESSION],
};

/** Every road from a launch on, and what it started. */
async function roads(on: With) {
	const one = agent(on);
	const table: Record<string, readonly string[]> = {};
	await one.launch();
	table["launch"] = one.did();
	await (await one.host()).restart([], MARK);
	table["restart"] = one.did();
	await (await one.host()).restart(ON_SESSION[on.kind] ?? [], MARK);
	table["on a session"] = one.did();
	if (on.account !== undefined) {
		one.moveTo("c");
		await (await one.host()).restart([], MARK);
		table["another account"] = one.did();
	}
	one.switchTo("other");
	await (await one.host()).restart([], MARK);
	table["another profile"] = one.did();

	const found = agent(on);
	await found.runs();
	await (await found.host()).restart([], MARK);
	table["an earlier DevHub's host"] = found.did();

	if ((on.machine ?? "local") === "local") {
		const old = agent(on);
		await old.launch();
		old.did();
		const cannot = new HostLinkFailure("not_in_place", "cannot", undefined);
		await (await old.host(cannot)).sleep(MARK);
		table["asleep in a host in its place"] = old.did();
	}
	if (on.kind === "claude") {
		await one
			.asides()
			.then((asides) =>
				asides.fork({
					session: SESSION,
					message: "why?",
					model: undefined,
					effort: undefined,
				}),
			)
			// This fork answers nothing.
			.catch(() => undefined);
		table["a side question"] = one.did();
	}
	return table;
}

/** What was asked and started, in its order, by case and road. */
const EXPECTED: Record<string, Record<string, readonly string[]>> = {
	Claude: {
		launch: [
			"trust",
			"secret <agent>.OWN_KEY",
			"directory",
			"starts on API?",
			"account of own for a new session",
			"backend",
			"spawn agent-host",
			"argv /bin/sh -c <host> devhub-agent-host <directory> /bin/own-claude --model m --add-dir=/skills <structured> <no schedules> --append-system-prompt <instructions>",
			"env <reads its secrets> CLAUDE_CODE_DISABLE_CRON=1 CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1 CLAUDE_CODE_SHELL=/devhub/bash CLAUDE_CONFIG_DIR=/own DEVHUB_CONTEXT=context OF=own SSH_AUTH_SOCK=/devhub.sock",
		],
		restart: [
			"secret <agent>.OWN_KEY",
			"starts on API?",
			"account of own for a new session",
			"backend",
			"in place",
			"argv /bin/own-claude --model m --add-dir=/skills <structured> <no schedules> --append-system-prompt <instructions>",
		],
		"on a session": [
			"secret <agent>.OWN_KEY",
			"starts on API?",
			"account of own for 0199a213-81c0-7800-8aa1-bbab2a035a53",
			"backend",
			"in place",
			"argv /bin/own-claude --model m --add-dir=/skills --resume 0199a213-81c0-7800-8aa1-bbab2a035a53 <structured> <no schedules> --append-system-prompt <instructions>",
		],
		"another profile": [
			"secret <agent>.OWN_KEY",
			"starts on API?",
			"account of other for a new session",
			"backend",
			"respawn agent-host",
			"argv /bin/sh -c <host> devhub-agent-host <directory> /bin/other-claude --model m --add-dir=/skills <structured> <no schedules> --append-system-prompt <instructions>",
			"env <reads its secrets> CLAUDE_CODE_DISABLE_CRON=1 CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1 CLAUDE_CODE_SHELL=/devhub/bash CLAUDE_CONFIG_DIR=/own DEVHUB_CONTEXT=context OF=other SSH_AUTH_SOCK=/devhub.sock",
		],
		"an earlier DevHub's host": [
			"trust",
			"secret <agent>.OWN_KEY",
			"starts on API?",
			"account of own for a new session",
			"backend",
			"respawn agent-host",
			"argv /bin/sh -c <host> devhub-agent-host <directory> /bin/own-claude --model m --add-dir=/skills <structured> <no schedules> --append-system-prompt <instructions>",
			"env <reads its secrets> CLAUDE_CODE_DISABLE_CRON=1 CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1 CLAUDE_CODE_SHELL=/devhub/bash CLAUDE_CONFIG_DIR=/own DEVHUB_CONTEXT=context OF=own SSH_AUTH_SOCK=/devhub.sock",
		],
		"asleep in a host in its place": [
			"secret <agent>.OWN_KEY",
			"starts on API?",
			"account of own for a new session",
			"backend",
			"respawn agent-host",
			"argv /bin/sh -c <host> devhub-agent-host <directory> sleep 2147483647",
			"env <reads its secrets> CLAUDE_CODE_DISABLE_CRON=1 CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1 CLAUDE_CODE_SHELL=/devhub/bash CLAUDE_CONFIG_DIR=/own DEVHUB_CONTEXT=context OF=own SSH_AUTH_SOCK=/devhub.sock",
		],
		"a side question": [
			"secret <fresh>.OWN_KEY",
			"beside what it is on",
			"beside",
			'argv /bin/other-claude --model m --add-dir=/skills --settings {"hooks":{"PreToolUse":[{"matcher":"*","hooks":[{"type":"command","command":"echo \'DevHub: 横の質問ではツールを使えません。会話から分かることだけで答えてください。\' >&2; exit 2"}]}]}} --no-session-persistence --max-turns 1 --resume 0199a213-81c0-7800-8aa1-bbab2a035a53 --fork-session <structured> <no schedules> --append-system-prompt <instructions>',
			"env CLAUDE_CODE_DISABLE_CRON=1 CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1 CLAUDE_CODE_SHELL=/devhub/bash CLAUDE_CONFIG_DIR=/own MACHINE=1 OF=other",
			"ended",
		],
	},
	"Claude, moved to another account, a server left out": {
		launch: [
			"trust",
			"secret <agent>.OWN_KEY",
			"directory",
			"starts on API?",
			"account of own for a new session",
			"backend",
			"spawn agent-host",
			'argv /bin/sh -c <host> devhub-agent-host <directory> /bin/own-claude --model m --settings {"disabledMcpjsonServers":["docs"]} --add-dir=/skills <structured> <no schedules> --append-system-prompt <instructions>',
			"env <reads its secrets> CLAUDE_CODE_DISABLE_CRON=1 CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1 CLAUDE_CODE_SHELL=/devhub/bash CLAUDE_CONFIG_DIR=/accounts/b DEVHUB_CONTEXT=context OF=own SSH_AUTH_SOCK=/devhub.sock",
		],
		restart: [
			"secret <agent>.OWN_KEY",
			"starts on API?",
			"account of own for a new session",
			"backend",
			"in place",
			'argv /bin/own-claude --model m --settings {"disabledMcpjsonServers":["docs"]} --add-dir=/skills <structured> <no schedules> --append-system-prompt <instructions>',
		],
		"on a session": [
			"secret <agent>.OWN_KEY",
			"starts on API?",
			"account of own for 0199a213-81c0-7800-8aa1-bbab2a035a53",
			"backend",
			"in place",
			'argv /bin/own-claude --model m --settings {"disabledMcpjsonServers":["docs"]} --add-dir=/skills --resume 0199a213-81c0-7800-8aa1-bbab2a035a53 <structured> <no schedules> --append-system-prompt <instructions>',
		],
		"another account": [
			"secret <agent>.OWN_KEY",
			"starts on API?",
			"account of own for a new session",
			"backend",
			"respawn agent-host",
			'argv /bin/sh -c <host> devhub-agent-host <directory> /bin/own-claude --model m --settings {"disabledMcpjsonServers":["docs"]} --add-dir=/skills <structured> <no schedules> --append-system-prompt <instructions>',
			"env <reads its secrets> CLAUDE_CODE_DISABLE_CRON=1 CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1 CLAUDE_CODE_SHELL=/devhub/bash CLAUDE_CONFIG_DIR=/accounts/c DEVHUB_CONTEXT=context OF=own SSH_AUTH_SOCK=/devhub.sock",
		],
		"another profile": [
			"secret <agent>.OWN_KEY",
			"starts on API?",
			"account of other for a new session",
			"backend",
			"respawn agent-host",
			'argv /bin/sh -c <host> devhub-agent-host <directory> /bin/other-claude --model m --settings {"disabledMcpjsonServers":["docs"]} --add-dir=/skills <structured> <no schedules> --append-system-prompt <instructions>',
			"env <reads its secrets> CLAUDE_CODE_DISABLE_CRON=1 CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1 CLAUDE_CODE_SHELL=/devhub/bash CLAUDE_CONFIG_DIR=/accounts/c DEVHUB_CONTEXT=context OF=other SSH_AUTH_SOCK=/devhub.sock",
		],
		"an earlier DevHub's host": [
			"trust",
			"secret <agent>.OWN_KEY",
			"starts on API?",
			"account of own for a new session",
			"backend",
			"respawn agent-host",
			'argv /bin/sh -c <host> devhub-agent-host <directory> /bin/own-claude --model m --settings {"disabledMcpjsonServers":["docs"]} --add-dir=/skills <structured> <no schedules> --append-system-prompt <instructions>',
			"env <reads its secrets> CLAUDE_CODE_DISABLE_CRON=1 CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1 CLAUDE_CODE_SHELL=/devhub/bash CLAUDE_CONFIG_DIR=/accounts/b DEVHUB_CONTEXT=context OF=own SSH_AUTH_SOCK=/devhub.sock",
		],
		"asleep in a host in its place": [
			"secret <agent>.OWN_KEY",
			"starts on API?",
			"account of own for a new session",
			"backend",
			"respawn agent-host",
			"argv /bin/sh -c <host> devhub-agent-host <directory> sleep 2147483647",
			"env <reads its secrets> CLAUDE_CODE_DISABLE_CRON=1 CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1 CLAUDE_CODE_SHELL=/devhub/bash CLAUDE_CONFIG_DIR=/accounts/b DEVHUB_CONTEXT=context OF=own SSH_AUTH_SOCK=/devhub.sock",
		],
		"a side question": [
			"secret <fresh>.OWN_KEY",
			"beside what it is on",
			"beside",
			'argv /bin/other-claude --model m --add-dir=/skills --settings {"disabledMcpjsonServers":["docs"],"hooks":{"PreToolUse":[{"matcher":"*","hooks":[{"type":"command","command":"echo \'DevHub: 横の質問ではツールを使えません。会話から分かることだけで答えてください。\' >&2; exit 2"}]}]}} --no-session-persistence --max-turns 1 --resume 0199a213-81c0-7800-8aa1-bbab2a035a53 --fork-session <structured> <no schedules> --append-system-prompt <instructions>',
			"env CLAUDE_CODE_DISABLE_CRON=1 CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1 CLAUDE_CODE_SHELL=/devhub/bash CLAUDE_CONFIG_DIR=/accounts/c MACHINE=1 OF=other",
			"ended",
		],
	},
	"Claude, bare, on a shell of its own": {
		launch: [
			"secret <agent>.OWN_KEY",
			"directory",
			"starts on API?",
			"account of own for a new session",
			"backend",
			"spawn agent-host",
			"argv /bin/sh -c <host> devhub-agent-host <directory> /bin/own-claude --model m <bare> <structured>",
			"env <reads its secrets> CLAUDE_CODE_DISABLE_CRON=1 CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1 CLAUDE_CODE_SHELL=/bin/own CLAUDE_CONFIG_DIR=/own DEVHUB_CONTEXT=context OF=own SSH_AUTH_SOCK=/devhub.sock",
		],
		restart: [
			"secret <agent>.OWN_KEY",
			"starts on API?",
			"account of own for a new session",
			"backend",
			"in place",
			"argv /bin/own-claude --model m <bare> <structured>",
		],
		"on a session": [
			"secret <agent>.OWN_KEY",
			"starts on API?",
			"account of own for 0199a213-81c0-7800-8aa1-bbab2a035a53",
			"backend",
			"in place",
			"argv /bin/own-claude --model m --resume 0199a213-81c0-7800-8aa1-bbab2a035a53 <bare> <structured>",
		],
		"another profile": [
			"secret <agent>.OWN_KEY",
			"starts on API?",
			"account of other for a new session",
			"backend",
			"respawn agent-host",
			"argv /bin/sh -c <host> devhub-agent-host <directory> /bin/other-claude --model m <bare> <structured>",
			"env <reads its secrets> CLAUDE_CODE_DISABLE_CRON=1 CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1 CLAUDE_CODE_SHELL=/bin/own CLAUDE_CONFIG_DIR=/own DEVHUB_CONTEXT=context OF=other SSH_AUTH_SOCK=/devhub.sock",
		],
		"an earlier DevHub's host": [
			"secret <agent>.OWN_KEY",
			"starts on API?",
			"account of own for a new session",
			"backend",
			"respawn agent-host",
			"argv /bin/sh -c <host> devhub-agent-host <directory> /bin/own-claude --model m <bare> <structured>",
			"env <reads its secrets> CLAUDE_CODE_DISABLE_CRON=1 CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1 CLAUDE_CODE_SHELL=/bin/own CLAUDE_CONFIG_DIR=/own DEVHUB_CONTEXT=context OF=own SSH_AUTH_SOCK=/devhub.sock",
		],
		"asleep in a host in its place": [
			"secret <agent>.OWN_KEY",
			"starts on API?",
			"account of own for a new session",
			"backend",
			"respawn agent-host",
			"argv /bin/sh -c <host> devhub-agent-host <directory> sleep 2147483647",
			"env <reads its secrets> CLAUDE_CODE_DISABLE_CRON=1 CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1 CLAUDE_CODE_SHELL=/bin/own CLAUDE_CONFIG_DIR=/own DEVHUB_CONTEXT=context OF=own SSH_AUTH_SOCK=/devhub.sock",
		],
		"a side question": [
			"secret <fresh>.OWN_KEY",
			"beside what it is on",
			"beside",
			'argv /bin/other-claude --model m --settings {"hooks":{"PreToolUse":[{"matcher":"*","hooks":[{"type":"command","command":"echo \'DevHub: 横の質問ではツールを使えません。会話から分かることだけで答えてください。\' >&2; exit 2"}]}]}} --no-session-persistence --max-turns 1 --resume 0199a213-81c0-7800-8aa1-bbab2a035a53 --fork-session <bare> <structured>',
			"env CLAUDE_CODE_DISABLE_CRON=1 CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1 CLAUDE_CODE_SHELL=/bin/own CLAUDE_CONFIG_DIR=/own MACHINE=1 OF=other",
			"ended",
		],
	},
	"Claude on an API key": {
		launch: [
			"trust",
			"secret <agent>.OWN_KEY",
			"directory",
			"starts on API?",
			"account of own for a new session",
			"backend",
			"spawn agent-host",
			"argv /bin/sh -c <host> devhub-agent-host <directory> /bin/sh -c <key agent> devhub-secrets /bin/own-claude --model m --add-dir=/skills <structured> <no schedules> --append-system-prompt <instructions>",
			"env <reads its secrets> CLAUDE_CODE_DISABLE_CRON=1 CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1 CLAUDE_CODE_SHELL=/devhub/bash CLAUDE_CONFIG_DIR=/own DEVHUB_CONTEXT=context OF=own SSH_AUTH_SOCK=/devhub.sock",
		],
		restart: [
			"secret <agent>.OWN_KEY",
			"starts on API?",
			"account of own for a new session",
			"backend",
			"in place",
			"argv /bin/sh -c <key agent> devhub-secrets /bin/own-claude --model m --add-dir=/skills <structured> <no schedules> --append-system-prompt <instructions>",
		],
		"on a session": [
			"secret <agent>.OWN_KEY",
			"starts on API?",
			"account of own for 0199a213-81c0-7800-8aa1-bbab2a035a53",
			"backend",
			"in place",
			"argv /bin/sh -c <key agent> devhub-secrets /bin/own-claude --model m --add-dir=/skills --resume 0199a213-81c0-7800-8aa1-bbab2a035a53 <structured> <no schedules> --append-system-prompt <instructions>",
		],
		"another profile": [
			"secret <agent>.OWN_KEY",
			"starts on API?",
			"account of other for a new session",
			"backend",
			"respawn agent-host",
			"argv /bin/sh -c <host> devhub-agent-host <directory> /bin/sh -c <key agent> devhub-secrets /bin/other-claude --model m --add-dir=/skills <structured> <no schedules> --append-system-prompt <instructions>",
			"env <reads its secrets> CLAUDE_CODE_DISABLE_CRON=1 CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1 CLAUDE_CODE_SHELL=/devhub/bash CLAUDE_CONFIG_DIR=/own DEVHUB_CONTEXT=context OF=other SSH_AUTH_SOCK=/devhub.sock",
		],
		"an earlier DevHub's host": [
			"trust",
			"secret <agent>.OWN_KEY",
			"starts on API?",
			"account of own for a new session",
			"backend",
			"respawn agent-host",
			"argv /bin/sh -c <host> devhub-agent-host <directory> /bin/sh -c <key agent> devhub-secrets /bin/own-claude --model m --add-dir=/skills <structured> <no schedules> --append-system-prompt <instructions>",
			"env <reads its secrets> CLAUDE_CODE_DISABLE_CRON=1 CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1 CLAUDE_CODE_SHELL=/devhub/bash CLAUDE_CONFIG_DIR=/own DEVHUB_CONTEXT=context OF=own SSH_AUTH_SOCK=/devhub.sock",
		],
		"asleep in a host in its place": [
			"secret <agent>.OWN_KEY",
			"starts on API?",
			"account of own for a new session",
			"backend",
			"respawn agent-host",
			"argv /bin/sh -c <host> devhub-agent-host <directory> sleep 2147483647",
			"env <reads its secrets> CLAUDE_CODE_DISABLE_CRON=1 CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1 CLAUDE_CODE_SHELL=/devhub/bash CLAUDE_CONFIG_DIR=/own DEVHUB_CONTEXT=context OF=own SSH_AUTH_SOCK=/devhub.sock",
		],
		"a side question": [
			"secret <fresh>.OWN_KEY",
			"beside what it is on",
			"beside",
			'argv /bin/sh -c <key aside> devhub-secrets /bin/other-claude --model m --add-dir=/skills --settings {"hooks":{"PreToolUse":[{"matcher":"*","hooks":[{"type":"command","command":"echo \'DevHub: 横の質問ではツールを使えません。会話から分かることだけで答えてください。\' >&2; exit 2"}]}]}} --no-session-persistence --max-turns 1 --resume 0199a213-81c0-7800-8aa1-bbab2a035a53 --fork-session <structured> <no schedules> --append-system-prompt <instructions>',
			"env CLAUDE_CODE_DISABLE_CRON=1 CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1 CLAUDE_CODE_SHELL=/devhub/bash CLAUDE_CONFIG_DIR=/own MACHINE=1 OF=other",
			"ended",
		],
	},
	"Claude on another machine": {
		launch: [
			"trust",
			"secret <agent>.OWN_KEY",
			"directory",
			"starts on API?",
			"backend",
			"spawn agent-host",
			"argv /bin/sh -c <host> devhub-agent-host <directory> /bin/sh -c <key agent> devhub-secrets /bin/own-claude --model m --add-dir=/skills <structured> <no schedules> --append-system-prompt <instructions>",
			"env <reads its secrets> CLAUDE_CODE_DISABLE_CRON=1 CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1 CLAUDE_CODE_SHELL=/devhub/bash CLAUDE_CONFIG_DIR=/own DEVHUB_CONTEXT=context OF=own",
		],
		restart: [
			"secret <agent>.OWN_KEY",
			"starts on API?",
			"backend",
			"in place",
			"argv /bin/sh -c <key agent> devhub-secrets /bin/own-claude --model m --add-dir=/skills <structured> <no schedules> --append-system-prompt <instructions>",
		],
		"on a session": [
			"secret <agent>.OWN_KEY",
			"starts on API?",
			"backend",
			"in place",
			"argv /bin/sh -c <key agent> devhub-secrets /bin/own-claude --model m --add-dir=/skills --resume 0199a213-81c0-7800-8aa1-bbab2a035a53 <structured> <no schedules> --append-system-prompt <instructions>",
		],
		"another account": [
			"secret <agent>.OWN_KEY",
			"starts on API?",
			"backend",
			"in place",
			"argv /bin/sh -c <key agent> devhub-secrets /bin/own-claude --model m --add-dir=/skills <structured> <no schedules> --append-system-prompt <instructions>",
		],
		"another profile": [
			"secret <agent>.OWN_KEY",
			"starts on API?",
			"backend",
			"respawn agent-host",
			"argv /bin/sh -c <host> devhub-agent-host <directory> /bin/sh -c <key agent> devhub-secrets /bin/other-claude --model m --add-dir=/skills <structured> <no schedules> --append-system-prompt <instructions>",
			"env <reads its secrets> CLAUDE_CODE_DISABLE_CRON=1 CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1 CLAUDE_CODE_SHELL=/devhub/bash CLAUDE_CONFIG_DIR=/own DEVHUB_CONTEXT=context OF=other",
		],
		"an earlier DevHub's host": [
			"trust",
			"secret <agent>.OWN_KEY",
			"starts on API?",
			"backend",
			"respawn agent-host",
			"argv /bin/sh -c <host> devhub-agent-host <directory> /bin/sh -c <key agent> devhub-secrets /bin/own-claude --model m --add-dir=/skills <structured> <no schedules> --append-system-prompt <instructions>",
			"env <reads its secrets> CLAUDE_CODE_DISABLE_CRON=1 CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1 CLAUDE_CODE_SHELL=/devhub/bash CLAUDE_CONFIG_DIR=/own DEVHUB_CONTEXT=context OF=own",
		],
		"a side question": [
			"secret <fresh>.OWN_KEY",
			"beside what it is on",
			"beside",
			'argv /bin/sh -c <key aside> devhub-secrets /bin/other-claude --model m --add-dir=/skills --settings {"hooks":{"PreToolUse":[{"matcher":"*","hooks":[{"type":"command","command":"echo \'DevHub: 横の質問ではツールを使えません。会話から分かることだけで答えてください。\' >&2; exit 2"}]}]}} --no-session-persistence --max-turns 1 --resume 0199a213-81c0-7800-8aa1-bbab2a035a53 --fork-session <structured> <no schedules> --append-system-prompt <instructions>',
			"env CLAUDE_CODE_DISABLE_CRON=1 CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1 CLAUDE_CODE_SHELL=/devhub/bash CLAUDE_CONFIG_DIR=/own MACHINE=1 OF=other",
			"ended",
		],
	},
	"Codex, a server left out": {
		launch: [
			"trust",
			"secret <fresh>.OWN_KEY",
			"asks Codex its sandbox, trusted",
			"secret <agent>.OWN_KEY",
			"directory",
			"spawn agent-host",
			'argv /bin/sh -c <host> devhub-agent-host <directory> /bin/sh -c <told to its commands> devhub-codex /bin/own-codex --model m -c projects={"/srv/api"={trust_level="trusted"}} -c mcp_servers={"docs"={enabled=false}} app-server',
			"env <reads its secrets> DEVHUB_CONTEXT=context OF=own SSH_AUTH_SOCK=/devhub.sock",
		],
		restart: [
			"secret <fresh>.OWN_KEY",
			"asks Codex its sandbox, trusted",
			"secret <agent>.OWN_KEY",
			"in place",
			'argv /bin/sh -c <told to its commands> devhub-codex /bin/own-codex --model m -c projects={"/srv/api"={trust_level="trusted"}} -c mcp_servers={"docs"={enabled=false}} app-server',
		],
		"on a session": [
			"secret <fresh>.OWN_KEY",
			"asks Codex its sandbox, trusted",
			"secret <agent>.OWN_KEY",
			"in place",
			'argv /bin/sh -c <told to its commands> devhub-codex /bin/own-codex --model m -c projects={"/srv/api"={trust_level="trusted"}} -c mcp_servers={"docs"={enabled=false}} app-server',
		],
		"another profile": [
			"secret <fresh>.OWN_KEY",
			"asks Codex its sandbox, trusted",
			"secret <agent>.OWN_KEY",
			"respawn agent-host",
			'argv /bin/sh -c <host> devhub-agent-host <directory> /bin/sh -c <told to its commands> devhub-codex /bin/other-codex --model m -c projects={"/srv/api"={trust_level="trusted"}} -c mcp_servers={"docs"={enabled=false}} app-server',
			"env <reads its secrets> DEVHUB_CONTEXT=context OF=other SSH_AUTH_SOCK=/devhub.sock",
		],
		"an earlier DevHub's host": [
			"trust",
			"secret <fresh>.OWN_KEY",
			"asks Codex its sandbox, trusted",
			"secret <agent>.OWN_KEY",
			"respawn agent-host",
			'argv /bin/sh -c <host> devhub-agent-host <directory> /bin/sh -c <told to its commands> devhub-codex /bin/own-codex --model m -c projects={"/srv/api"={trust_level="trusted"}} -c mcp_servers={"docs"={enabled=false}} app-server',
			"env <reads its secrets> DEVHUB_CONTEXT=context OF=own SSH_AUTH_SOCK=/devhub.sock",
		],
		"asleep in a host in its place": [
			"secret <fresh>.OWN_KEY",
			"asks Codex its sandbox, trusted",
			"secret <agent>.OWN_KEY",
			"respawn agent-host",
			"argv /bin/sh -c <host> devhub-agent-host <directory> sleep 2147483647",
			"env <reads its secrets> DEVHUB_CONTEXT=context OF=own SSH_AUTH_SOCK=/devhub.sock",
		],
	},
	"OpenCode, a server left out": {
		launch: [
			"trust",
			"secret <agent>.OWN_KEY",
			"directory",
			"spawn agent-host",
			"argv /bin/sh -c <host> devhub-agent-host <directory> /bin/own-opencode acp",
			'env <reads its secrets> DEVHUB_CONTEXT=context OF=own OPENCODE_CONFIG_CONTENT={"model":"m","mcp":{"docs":{"enabled":false}}} SSH_AUTH_SOCK=/devhub.sock',
		],
		restart: [
			"secret <agent>.OWN_KEY",
			"in place",
			"argv /bin/own-opencode acp",
		],
		"on a session": [
			"secret <agent>.OWN_KEY",
			"in place",
			"argv /bin/own-opencode acp",
		],
		"another profile": [
			"secret <agent>.OWN_KEY",
			"respawn agent-host",
			"argv /bin/sh -c <host> devhub-agent-host <directory> /bin/other-opencode acp",
			'env <reads its secrets> DEVHUB_CONTEXT=context OF=other OPENCODE_CONFIG_CONTENT={"model":"m","mcp":{"docs":{"enabled":false}}} SSH_AUTH_SOCK=/devhub.sock',
		],
		"an earlier DevHub's host": [
			"trust",
			"secret <agent>.OWN_KEY",
			"respawn agent-host",
			"argv /bin/sh -c <host> devhub-agent-host <directory> /bin/own-opencode acp",
			'env <reads its secrets> DEVHUB_CONTEXT=context OF=own OPENCODE_CONFIG_CONTENT={"model":"m","mcp":{"docs":{"enabled":false}}} SSH_AUTH_SOCK=/devhub.sock',
		],
		"asleep in a host in its place": [
			"secret <agent>.OWN_KEY",
			"respawn agent-host",
			"argv /bin/sh -c <host> devhub-agent-host <directory> sleep 2147483647",
			'env <reads its secrets> DEVHUB_CONTEXT=context OF=own OPENCODE_CONFIG_CONTENT={"model":"m","mcp":{"docs":{"enabled":false}}} SSH_AUTH_SOCK=/devhub.sock',
		],
	},
	Cursor: {
		launch: [
			"trust",
			"secret <agent>.OWN_KEY",
			"directory",
			"spawn agent-host",
			"argv /bin/sh -c <host> devhub-agent-host <directory> /bin/own-cursor --trust --approve-mcps acp",
			"env <reads its secrets> DEVHUB_CONTEXT=context OF=own SSH_AUTH_SOCK=/devhub.sock",
		],
		restart: [
			"secret <agent>.OWN_KEY",
			"in place",
			"argv /bin/own-cursor --trust --approve-mcps acp",
		],
		"on a session": [
			"secret <agent>.OWN_KEY",
			"in place",
			"argv /bin/own-cursor --trust --approve-mcps acp",
		],
		"another profile": [
			"secret <agent>.OWN_KEY",
			"respawn agent-host",
			"argv /bin/sh -c <host> devhub-agent-host <directory> /bin/other-cursor --trust --approve-mcps acp",
			"env <reads its secrets> DEVHUB_CONTEXT=context OF=other SSH_AUTH_SOCK=/devhub.sock",
		],
		"an earlier DevHub's host": [
			"trust",
			"secret <agent>.OWN_KEY",
			"respawn agent-host",
			"argv /bin/sh -c <host> devhub-agent-host <directory> /bin/own-cursor --trust --approve-mcps acp",
			"env <reads its secrets> DEVHUB_CONTEXT=context OF=own SSH_AUTH_SOCK=/devhub.sock",
		],
		"asleep in a host in its place": [
			"secret <agent>.OWN_KEY",
			"respawn agent-host",
			"argv /bin/sh -c <host> devhub-agent-host <directory> sleep 2147483647",
			"env <reads its secrets> DEVHUB_CONTEXT=context OF=own SSH_AUTH_SOCK=/devhub.sock",
		],
	},
};

describe("what a GUI Agent's CLI is started as", () => {
	beforeEach(() => {
		vi.spyOn(console, "warn").mockImplementation(() => undefined);
		vi.spyOn(console, "info").mockImplementation(() => undefined);
		installSecretResolver({
			resolve: async () => new SecretValue("never in a command"),
		});
	});
	afterEach(() => {
		installSecretResolver(undefined);
		vi.restoreAllMocks();
	});

	const cases: Readonly<Record<string, With>> = {
		Claude: { kind: "claude" },
		"Claude, moved to another account, a server left out": {
			kind: "claude",
			account: "b",
			leftOut: true,
		},
		"Claude, bare, on a shell of its own": {
			kind: "claude",
			bare: true,
			shell: "/bin/own",
		},
		"Claude on an API key": { kind: "claude", api: true },
		"Claude on another machine": {
			kind: "claude",
			machine: "ssh:box" as MachineId,
			account: "b",
			api: true,
		},
		"Codex, a server left out": { kind: "codex", leftOut: true },
		"OpenCode, a server left out": { kind: "opencode", leftOut: true },
		Cursor: { kind: "cursor" },
	};
	it.each(Object.entries(cases))("%s", async (name, on) => {
		const table = await roads(on);
		expect(table).toEqual(EXPECTED[name]);
	});

	const inOwn = async (profiles: boolean) => {
		const one = agent({
			kind: "codex",
			sandbox: "workspace-write",
			holdsOwn: { profiles },
		});
		await one.launch();
		// Asking it places its secrets too, as any start of it does.
		const launch = one.did().filter((each) => !each.startsWith("secret"));
		return {
			one,
			launch,
			argv: launch.find((each) => each.startsWith("argv")),
		};
	};

	it("is a Codex on DevHub's permission profile where its folder holds DevHub's own, asked again for another profile", async () => {
		const { one, launch, argv } = await inOwn(true);
		expect(launch.slice(0, 3)).toEqual([
			"trust",
			"asks Codex",
			"asks Codex, trusted",
		]);
		expect(argv).toContain(
			`-c default_permissions="devhub" -c permissions.devhub={"extends"=":workspace","workspace_roots"={"/data"=true},"network"={"enabled"=true},"filesystem"={"${ROOT}/.devhub"="read"}}`,
		);
		expect(argv).not.toContain("sandbox_mode");
		expect(await one.codex()).toMatchObject({
			profiles: true,
			workspace: undefined,
		});
		one.did();
		await (await one.host()).restart([], MARK);
		expect(one.did()).not.toContain("trust");
		one.switchTo("other");
		await (await one.host()).restart([], MARK);
		expect(one.did()).toContain("asks Codex, trusted");
	});

	it("is a Codex asked what its workspace-write sandbox gives at each start on another one, for its thread will not say it", async () => {
		const readOnly = agent({ kind: "codex", sandbox: "read-only" });
		await readOnly.launch();
		expect(readOnly.did()).toContain("asks Codex its sandbox, trusted");
		expect(await readOnly.codex()).toMatchObject({
			profiles: false,
			workspace: { roots: ["/data"], network: true },
		});
		await (await readOnly.host()).restart([], MARK);
		expect(readOnly.did()).toContain("asks Codex its sandbox, trusted");

		const onIt = agent({ kind: "codex", sandbox: "workspace-write" });
		await onIt.launch();
		expect(onIt.did().join("\n")).not.toContain("asks Codex");
		expect((await onIt.codex())?.workspace).toBeUndefined();
	});

	it("is a Codex too old for that as it was", async () => {
		const { one, launch, argv } = await inOwn(false);
		expect(launch.slice(0, 2)).toEqual(["trust", "asks Codex"]);
		expect(launch).not.toContain("asks Codex, trusted");
		expect(argv).toContain("sandbox_mode=workspace-write");
		expect(argv).not.toContain("permissions");
		expect((await one.codex())?.profiles).toBe(false);
	});

	it("is not made of a profile that gives a key as plain text: nothing is asked, placed or moved for it", async () => {
		const one = agent({ kind: "claude", plainKey: true });
		await one.runs();
		await expect((await one.host()).restart([], MARK)).rejects.toThrow(
			/API_KEY/u,
		);
		const asides = await one.asides();
		await expect(
			asides.fork({
				session: SESSION,
				message: "why?",
				model: undefined,
				effort: undefined,
			}),
		).rejects.toThrow(/API_KEY/u);
		expect(one.did()).toEqual([]);
	});
});
