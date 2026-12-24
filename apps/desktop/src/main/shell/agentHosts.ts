/**
 * What an Agent runs on and what its CLI is started as: its machine and place,
 * its host's files there, and the program, arguments, environment and secrets
 * of each start (`#composed`), with the trust, the account and the backend it
 * is made with. A launch (`agentStarts.ts`), and the conversation that starts
 * the CLI again, in its host or in another in that one's place, or forks it
 * (`agentConversations.ts`), all ask here, so a restart goes on with the
 * answers its launch had. What one start differs by is its argument
 * (`HostedStart`).
 */

import type { Runs } from "../agent/conversation/conversation.js";
import { failureReason } from "../failureReason.js";
import { Refusal } from "../../model/refusal.js";
import type { Runtime } from "../runtime/runtime.js";
import { pickedSession } from "../agent/conversation/sessionArgs.js";
import type { MachineId } from "../../model/machineId.js";
import type { AgentId, SessionId } from "../../model/ids.js";
import { type AgentProfile, guiAgentKind } from "../../model/agentProfile.js";
import {
	accountsHere,
	billedByDevhub,
	type BesideAgent,
} from "../agent/claudeBilling.js";
import {
	onApiKey,
	type ApiKeyStart,
} from "../agent/conversation/claude/apiKeyStart.js";
import {
	agentStateDirectory,
	guiAgentCli,
	hostSessionCommand,
} from "../agent/conversation/hostCommand.js";
import type { RestartedCli } from "../agent/conversation/hostLink.js";
import {
	startsAnotherHost,
	type HostStart,
} from "../agent/conversation/hostStart.js";
import { forkArgs } from "../agent/conversation/claude/sessionArgs.js";
import {
	codexGuiInstructions,
	withDevhubSkill,
	type DevhubSkill,
} from "../agent/devhubSkill.js";
import {
	canKeepOut,
	startsOffWorkspace,
	canStartWithout,
	withProjectTrust,
} from "../agent/projectTrust.js";
import {
	codexOrchestratorInstructions,
	withOrchestratorSkill,
} from "../orchestrator/orchestratorSkill.js";
import {
	profileEnvironment,
	profileProcess,
	type ProfileProcess,
} from "../secrets/secretLaunch.js";
import {
	codexProfileWorkspace,
	codexWorkspaceWrite,
} from "../agent/conversation/codex/workspaceWrite.js";
import type { WorkspaceWrite } from "../agent/conversation/codex/modes.js";
import type { CodexNow } from "../agent/conversation/agentAdapter.js";
import { describeServer, type TrustOutcome } from "../trust/folderTrust.js";
import type { TailscaleSignIn } from "../runtime/tailscaleCheck.js";
import type { AgentSessionCommand } from "../terminal/ports.js";
import type { CancellationToken } from "../terminal/ports.js";
import {
	agentShellEnvironment,
	underShell,
	withContext,
	withEnvironment,
} from "./agentEnvironment.js";
import type { AgentWiringOptions } from "./agentWiring.js";
import { AgentNotOpen } from "../../model/notOpen.js";

export type AgentHostsOptions = Pick<
	AgentWiringOptions,
	| "claudeAccount"
	| "claudeAccountEnv"
	| "claudeBackend"
	| "claudeBeside"
	| "claudeLaunchEnv"
	| "claudeStarted"
	| "claudeMayWrite"
	| "devhubSkill"
	| "folderTrust"
	| "machineOf"
	| "machineRuntime"
	| "model"
	| "orchestratorSkill"
	| "profileTag"
	| "report"
	| "sessionContext"
	| "signInOf"
	| "sshEnvironment"
	| "startsOnApi"
>;

/** An Agent, where it runs. */
export interface AgentPlace {
	readonly agentId: AgentId;
	readonly machine: MachineId;
	/** Its Workspace's folder there. */
	readonly root: string;
}

/**
 * What one start of an Agent's CLI differs by from another. All else (the
 * program, its environment, what is asked before it and in which order) is
 * the same for every start (`AgentHosts.#composed`).
 */
interface HostedStart {
	/**
	 * The arguments that pick its session, in place of the profile's own;
	 * undefined: the profile's (a launch, whose profile names the session it
	 * goes on with).
	 */
	readonly session: readonly string[] | undefined;
	/**
	 * Whose delivery files its secrets are placed in: the Agent's own, which
	 * its host reads at every start; undefined: ones of its own, for a program
	 * beside the host, which would take the host's away.
	 */
	readonly slot: AgentId | undefined;
	/** Its Agent was closed: nobody waits for the trust question's answer. */
	readonly closed?: CancellationToken;
	/** The profile's arguments, DevHub's among them, as this start has them. */
	readonly args?: (args: readonly string[]) => readonly string[];
	/** What it is billed to: asked once nothing of the profile's refuses the start, for it may move the Agent. */
	readonly on: (plain: AgentSessionCommand) => Promise<ClaudeOn>;
}

/** What a Claude CLI runs on: its account's variables, and the API key while it is on that. */
interface ClaudeOn {
	readonly env?: Readonly<Record<string, string>> | undefined;
	readonly apiKey?: ApiKeyStart | undefined;
}

/** What came of the question of an Agent's folder, and what a Codex kept out of some of it is started with. */
type StartTrust = TrustOutcome & { readonly workspace?: WorkspaceWrite };

/** What `codexProfileWorkspace` was asked with: another profile's is asked for again. */
function madeFrom({ command, args, env }: AgentProfile): string {
	return JSON.stringify([command, args, [...env]]);
}

/**
 * Whether `profile`'s CLI can be told to keep out of folders below `root`.
 * One that cannot be asked is taken for one that cannot, and the question
 * says what it could then do.
 */
async function keepsOut(
	runtime: Runtime,
	profile: AgentProfile,
	root: string,
): Promise<boolean> {
	if (!canKeepOut(profile)) return false;
	try {
		return (await codexProfileWorkspace(runtime, profile, root)) !== undefined;
	} catch (error: unknown) {
		console.warn(
			`[devhub] what ${profile.command} can be kept out of could not be read, so the question of trust says it: ${failureReason(error, "codex did not answer")}`,
		);
		return false;
	}
}

export class AgentHosts {
	readonly #options: AgentHostsOptions;
	/**
	 * The GUI Agents whose running host this DevHub started — launched, or
	 * started in another's place — and so runs in this DevHub's environment,
	 * with what each was started as (`hostStart.ts`). A host found running from an earlier DevHub is not
	 * here: the next start of its CLI is made in a host of this DevHub's, so
	 * a PATH fixed by starting DevHub again reaches the Agent's CLI.
	 */
	readonly #startedHere = new Map<AgentId, HostStart>();
	/** What each GUI Agent's last start was composed as: what a host started now runs. */
	readonly #composedAs = new Map<AgentId, HostStart>();
	/** `/devhub` on each GUI Agent's machine, as last found (`skillFor`). */
	readonly #skills = new Map<AgentId, DevhubSkill | undefined>();
	/**
	 * Each GUI Agent's trust, asked once per open in this DevHub
	 * (`trust/folderTrust.ts`): its launch asks, and its conversation, which
	 * starts the CLI again on a restart, goes on with the same answer, so a
	 * server left out at the launch stays out and is not asked about twice.
	 * Forgotten when the Agent ends or the question fails.
	 */
	readonly #trustOutcomes = new Map<AgentId, Promise<StartTrust>>();
	/** The Codexes started with DevHub's permission profile, each by what of its profile that was made from (`madeFrom`). */
	readonly #onProfile = new Map<AgentId, string>();
	/** What a workspace-write sandbox of each Codex last started on another gives (`CodexNow.workspace`). */
	readonly #workspaces = new Map<AgentId, WorkspaceWrite>();

	constructor(options: AgentHostsOptions) {
		this.#options = options;
	}

	/**
	 * The machine an Agent is on, from the model.
	 *
	 * Never remembered beside the Agent: a Workspace can be relocated, and a
	 * cached machine would be a second answer to "where does this run" with no
	 * way to tell which of the two had gone stale.
	 */
	machineOfAgent(agentId: AgentId): MachineId | undefined {
		const workspace = this.#options.model().workspaceForAgent(agentId);
		return workspace ? this.#options.machineOf(workspace.id) : undefined;
	}

	/** The sign-in `machine` is held for, if any (`AgentWiringOptions.signInOf`). */
	readonly signInOf = (machine: MachineId): TailscaleSignIn | undefined =>
		this.#options.signInOf?.(machine);

	/** Where an Agent runs and what it runs: what its sessions are read with. */
	placeOf(agentId: AgentId) {
		const agent = this.#options.model().agent(agentId);
		const workspace = this.#options.model().workspaceForAgent(agentId);
		const machine = this.machineOfAgent(agentId);
		if (
			agent === undefined ||
			workspace === undefined ||
			machine === undefined
		) {
			throw new AgentNotOpen(agentId);
		}
		return {
			agent,
			workspace,
			machine,
			runtime: this.#options.machineRuntime(machine),
		};
	}

	/**
	 * What the person knows a running Agent by. Its conversation is made for
	 * an Agent the model has; one it does not is DevHub's own bug.
	 */
	agentName(agentId: AgentId): string {
		if (this.#options.model().agent(agentId) === undefined)
			throw new Error(`Agent ${agentId} is not in the model`);
		return this.#options.model().agentLabel(agentId);
	}

	/** Where its host keeps its files on `machine`. */
	async stateDirectory(machine: MachineId, agentId: AgentId) {
		return agentStateDirectory(
			await this.#options.machineRuntime(machine).home(),
			this.#options.profileTag,
			agentId,
		);
	}

	/** Its trust, asked about on the first ask of this open (`#trustOutcomes`). */
	#trustOf(
		{ agentId, machine, root }: AgentPlace,
		profile: AgentProfile,
		/** Its Agent was closed: nobody waits for the answer. */
		gone: CancellationToken | undefined,
	): Promise<StartTrust> {
		const known = this.#trustOutcomes.get(agentId);
		const made = this.#onProfile.get(agentId);
		if (
			known !== undefined &&
			(made === undefined || made === madeFrom(profile))
		)
			return known;
		this.#onProfile.delete(agentId);
		const kind = guiAgentKind(profile.kind);
		// What the person knows it by: the question names it so.
		const name = this.agentName(agentId);
		const runtime = this.#options.machineRuntime(machine);
		const run = this.#options.folderTrust
			.check(
				runtime,
				machine,
				root,
				{ waits: "agent", agentId, name },
				{
					cli: kind,
					partial: canStartWithout(profile),
					keepsOut: () => keepsOut(runtime, profile, root),
					env: Object.fromEntries(profile.env),
				},
				gone,
			)
			.then(async (outcome): Promise<StartTrust> => {
				if (outcome.leftOut.length > 0) {
					this.#options.report({
						level: "info",
						summary: `「${name}」は、信頼されていない MCP サーバーを使わずに起動します。`,
						detail: `${outcome.leftOut.map(describeServer).join("、")}\n開き直すと、もう一度確認します。`,
					});
				}
				if (outcome.programsOff.length > 0) {
					this.#options.report({
						level: "info",
						summary: `「${name}」は、信頼されていない上のフォルダのフォーマッターと言語サーバーを使わずに起動します。`,
						detail: `${outcome.programsOff.map((program) => program.name).join("、")}\n開き直すと、もう一度確認します。`,
					});
				}
				if (outcome.keepOut.length === 0) return outcome;
				const workspace = await codexProfileWorkspace(
					runtime,
					profile,
					root,
					outcome.projectRoot,
				);
				if (workspace === undefined)
					throw new Refusal(
						`「${name}」の Codex は、起動の準備中に権限プロファイルを使えなくなりました。Codex を更新していたなら、終わってからもう一度始めてください。`,
					);
				this.#onProfile.set(agentId, madeFrom(profile));
				return { ...outcome, workspace };
			});
		this.#trustOutcomes.set(agentId, run);
		run.catch(() => this.#trustOutcomes.delete(agentId));
		return run;
	}

	/**
	 * The CLI (or the person's own command) of an Agent at `at` started from
	 * `profile`: the one place a start is put together. In this order:
	 *
	 * 1. What refuses it whatever the person answers: a key the profile gives
	 *    as plain text, a machine with no shell Claude Code can use.
	 * 2. The trust of its folder, which can wait for the person for hours.
	 * 3. DevHub's skills, which it would run with.
	 * 4. The profile's secrets, placed for it once nothing waits any more: a
	 *    delivery file is swept after `SWEEP_MINUTES`.
	 * 5. What it is billed to (`how.on`).
	 *
	 * Its variables, the later over the earlier: DevHub's shell, the profile's
	 * own (with what trust adds), those of the CLI's structured mode, its
	 * account's. A bare session loads nothing of the project and is given
	 * none of DevHub's additions (`bare.ts`): nothing to trust, nothing added.
	 */
	async #composed(
		at: AgentPlace,
		profile: AgentProfile,
		how: HostedStart,
	): Promise<AgentSessionCommand> {
		const { agentId, machine } = at;
		const runtime = () => this.#options.machineRuntime(machine);
		profileEnvironment(profile);
		const shell = await agentShellEnvironment(profile.kind, runtime);
		const gui = profile.presentation === "gui";
		const trust =
			gui && !profile.bare
				? await this.#trustOf(at, profile, how.closed)
				: undefined;
		const trusted =
			trust === undefined
				? profile
				: withProjectTrust(profile, trust, trust.workspace);
		if (gui) await this.#readWorkspace(at, profile, trust);
		const skill = await this.skillFor(at, profile);
		const skilled = profile.bare
			? profile
			: withOrchestratorSkill(
					withDevhubSkill(trusted, skill),
					this.#options.orchestratorSkill?.(agentId),
				);
		const started = await profileProcess(skilled, runtime, how.slot);
		const args = how.args?.(skilled.args) ?? skilled.args;
		// The person's own command runs as it is: no structured mode, no host.
		const plain = gui
			? guiAgentCli(
					{
						kind: profile.kind,
						command: profile.command,
						args,
						bare: profile.bare,
						...(skill === undefined ? {} : { devhubCli: skill.cli }),
					},
					started,
					how.session,
				)
			: { file: profile.command, args: [...args], env: started.env };
		const { env, apiKey } = await how.on(plain);
		const cli = underShell({ ...plain, env: { ...plain.env, ...env } }, shell);
		return {
			...(apiKey === undefined ? cli : onApiKey(cli, apiKey)),
			...(Object.keys(started.secrets).length === 0
				? {}
				: { secrets: started.secrets }),
		};
	}

	/**
	 * What a turn put on Auto keeps of the person's settings, for a Codex
	 * whose thread will not say it. One that does not answer starts all the
	 * same: Auto then says that they are not used (`CodexSession.facts`).
	 */
	async #readWorkspace(
		{ agentId, machine, root }: AgentPlace,
		profile: AgentProfile,
		trust: StartTrust | undefined,
	): Promise<void> {
		this.#workspaces.delete(agentId);
		if (!startsOffWorkspace(profile) || trust?.workspace !== undefined) return;
		try {
			this.#workspaces.set(
				agentId,
				await codexWorkspaceWrite(
					this.#options.machineRuntime(machine),
					profile,
					root,
					trust?.projectRoot,
				),
			);
		} catch (error: unknown) {
			console.warn(
				`[devhub] what ${profile.command} may write with could not be read, so its Auto mode says so: ${failureReason(error, "codex did not answer")}`,
			);
		}
	}

	/**
	 * What a start in the Agent's own host runs on, the first and every later
	 * one (a CLI woken for a message among them): whether the subscription's
	 * window is full, for which it starts on the API; its account, decided
	 * now, which may move it to another; and then its backend.
	 */
	async #billed(
		at: AgentPlace,
		profile: AgentProfile,
		plain: AgentSessionCommand,
	): Promise<ClaudeOn> {
		if (!billedByDevhub(profile.kind)) return {};
		this.#options.startsOnApi?.(at.agentId, profile.id);
		return {
			env: accountsHere(profile.kind, at.machine)
				? this.#options.claudeLaunchEnv?.(
						at.agentId,
						profile.id,
						pickedSession("claude", plain.args),
					)
				: undefined,
			apiKey: await this.#options.claudeBackend?.(at.agentId, at.machine),
		};
	}

	/** A start of the Agent's own is composed: what its next host is started as. */
	#noted(at: AgentPlace, profile: AgentProfile): HostStart {
		const start = {
			profile,
			account: accountsHere(profile.kind, at.machine)
				? this.#options.claudeAccount?.(at.agentId, profile.id)
				: undefined,
		};
		this.#composedAs.set(at.agentId, start);
		return start;
	}

	/** The launch of an Agent, or of what takes the place of the program its PTY runs. */
	async launched(
		at: AgentPlace,
		profile: AgentProfile,
		{
			closed,
			ready,
		}: {
			readonly closed: CancellationToken | undefined;
			/** What is done on the machine for it before its account is decided: what it goes on with is there then. */
			readonly ready: () => Promise<void>;
		},
	): Promise<AgentSessionCommand> {
		const cli = await this.#composed(at, profile, {
			session: undefined,
			slot: at.agentId,
			...(closed === undefined ? {} : { closed }),
			on: async (plain) => {
				await ready();
				return this.#billed(at, profile, plain);
			},
		});
		this.#noted(at, profile);
		return cli;
	}

	/**
	 * The CLI of an Agent that has a host, on the session `session` picks:
	 * for every start but the first (a restart, a rewind, a `/resume`, a wake,
	 * a switch of profile, account or backend). `freshHost`: its environment
	 * is not the running host's (`hostStart.ts`), asked once the account is
	 * decided.
	 */
	async again(
		at: AgentPlace,
		profile: AgentProfile,
		session: readonly string[],
	): Promise<RestartedCli> {
		const cli = await this.#composed(at, profile, {
			session,
			slot: at.agentId,
			on: (plain) => this.#billed(at, profile, plain),
		});
		return startsAnotherHost(
			this.#startedHere.get(at.agentId),
			this.#noted(at, profile),
		)
			? { ...cli, freshHost: true }
			: cli;
	}

	/**
	 * A process beside the Agent's, forked off its session (a side
	 * question's): on what the Agent is on now, which stays as it is, for the
	 * Agent's own turn may be running on it. It is no session of DevHub's, so
	 * it has neither the Agent's ssh nor its context (`inSession`). `ended` is
	 * told what it used, however it ended: it is counted, and its key's file
	 * goes.
	 */
	async forked(
		at: AgentPlace,
		profile: AgentProfile,
		session: SessionId,
		args: (args: readonly string[]) => readonly string[],
	): Promise<{
		readonly cli: AgentSessionCommand;
		readonly ended: BesideAgent["ended"];
	}> {
		let beside: BesideAgent | undefined;
		const cli = await this.#composed(at, profile, {
			session: forkArgs(session),
			slot: undefined,
			args,
			on: async () => {
				beside = billedByDevhub(profile.kind)
					? await this.#options.claudeBeside?.(
							at.agentId,
							profile.id,
							at.machine,
						)
					: undefined;
				return beside ?? {};
			},
		});
		return { cli, ended: beside?.ended ?? (() => Promise.resolve()) };
	}

	/**
	 * What a command of the Agent's CLI that is no conversation (a sign-in to
	 * an MCP server) runs with, beside its host: DevHub's shell, the
	 * profile's variables, and the account the Agent is on now, whose folder
	 * is the one its host reads what the command writes from.
	 */
	async commandBeside(
		{ agentId, machine }: Pick<AgentPlace, "agentId" | "machine">,
		profile: AgentProfile,
	): Promise<ProfileProcess> {
		const runtime = () => this.#options.machineRuntime(machine);
		const started = await profileProcess(profile, runtime);
		const account = accountsHere(profile.kind, machine)
			? this.#options.claudeAccountEnv?.(agentId, profile.id)
			: undefined;
		return {
			...started,
			env: {
				...(await agentShellEnvironment(profile.kind, runtime)),
				...started.env,
				...account,
			},
		};
	}

	/** `cli` under a host in `directory`, as the Agent's session runs it. */
	hosted(
		at: AgentPlace,
		directory: string,
		{ secrets, ...cli }: AgentSessionCommand,
	): AgentSessionCommand {
		return this.inSession(at, hostSessionCommand(directory, cli, secrets));
	}

	/** `command` as the Agent's session: with DevHub's ssh on this machine, and what the session is for. */
	inSession(
		{ machine, agentId }: AgentPlace,
		command: AgentSessionCommand,
	): AgentSessionCommand {
		return withContext(
			withEnvironment(
				command,
				this.#options.sshEnvironment?.(machine, agentId),
			),
			this.#options.sessionContext?.(agentId),
		);
	}

	/** `/devhub` on its machine as of now; none for a bare one, which is given nothing of DevHub's. */
	async skillFor(
		{ agentId, machine }: AgentPlace,
		profile: AgentProfile,
	): Promise<DevhubSkill | undefined> {
		const skill = profile.bare
			? undefined
			: await this.#options.devhubSkill?.(machine);
		this.#skills.set(agentId, skill);
		return skill;
	}

	/** What the adapter of a Codex asks for as it goes (`CodexNow`). */
	codexNow(at: AgentPlace, profile: AgentProfile): CodexNow {
		return {
			instructions: this.#codexInstructions(at, profile),
			profiles: this.#onProfile.has(at.agentId),
			workspace: this.#workspaces.get(at.agentId),
		};
	}

	/** What Codex's thread is told of DevHub, by the skill last found on its machine; none for a bare one. */
	#codexInstructions(
		{ agentId }: AgentPlace,
		profile: AgentProfile,
	): string | undefined {
		if (profile.bare) return undefined;
		const orchestrator = this.#options.orchestratorSkill?.(agentId);
		return codexGuiInstructions(
			this.#skills.get(agentId),
			orchestrator === undefined
				? []
				: [codexOrchestratorInstructions(orchestrator)],
		);
	}

	/**
	 * A host was started for `agentId`, as its last start was composed. None is
	 * known of an Agent closed while its host started (`forget`), which has no
	 * next start.
	 */
	started(agentId: AgentId): void {
		const start = this.#composedAs.get(agentId);
		if (start !== undefined) this.#startedHere.set(agentId, start);
		this.cliStarted(agentId);
	}

	/** Its CLI runs as its last start was composed, in a host started for it or in the one it had. */
	cliStarted(agentId: AgentId): void {
		this.#options.claudeStarted?.(agentId);
	}

	/** Whether what it runs on may be asked for more (`MayWrite`). */
	async mayWrite(agentId: AgentId, runs: Runs): Promise<string | undefined> {
		return this.#options.claudeMayWrite?.(agentId, runs);
	}

	/** Its host is no more: the next one is asked about, and started, afresh. */
	forget(agentId: AgentId): void {
		this.#trustOutcomes.delete(agentId);
		this.#onProfile.delete(agentId);
		this.#workspaces.delete(agentId);
		this.#startedHere.delete(agentId);
		this.#composedAs.delete(agentId);
		this.#skills.delete(agentId);
	}
}
