/**
 * What an Agent runs on and what its CLI is started as (`docs/agent-gui.md`,
 * "The host, the journal, and restarts"). A launch (`agentStarts.ts`), and the
 * conversation that starts the CLI again or forks it (`agentConversations.ts`),
 * all ask here, so a restart goes on with the answers its launch had.
 */

import { machineOfAgent } from "./workspaceMachines.js";
import type { Runs } from "../agent/conversation/conversation.js";
import { failureReason } from "../failureReason.js";
import { Refusal } from "../../model/refusal.js";
import type { Runtime } from "../runtime/runtime.js";
import { pickedSession } from "../agent/conversation/sessionArgs.js";
import type {
	MachineFolder,
	MachineId,
	AgentOnMachine,
} from "../../model/machineId.js";
import type { AgentId, SessionId } from "../../model/ids.js";
import { type AgentProfile, guiAgentKind } from "../../model/agentProfile.js";
import {
	type BesideAgent,
	accountsHere,
	billedByDevhub,
} from "../agent/claudeBilling.js";
import { onApiKey } from "../agent/conversation/claude/apiKeyStart.js";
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
import type {
	AgentSessionCommand,
	CancellationToken,
} from "../terminal/ports.js";
import {
	agentShellEnvironment,
	underShell,
	withContext,
	withEnvironment,
} from "./agentEnvironment.js";
import type { AgentWiringOptions } from "./agentWiring.js";
import { AgentNotOpen } from "../../model/notOpen.js";
import type { ComposedFork } from "../agent/conversation/aside.js";

const ASKED_ON_REOPEN = "開き直すと、もう一度確認します。";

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

export interface AgentPlace extends MachineFolder, AgentOnMachine {}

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
	readonly args?: (args: readonly string[]) => readonly string[];
	/** What it is billed to: asked once nothing of the profile's refuses the start, for it may move the Agent. */
	readonly on: (plain: AgentSessionCommand) => Promise<ClaudeOn>;
}

type ClaudeOn = Partial<Pick<BesideAgent, "env" | "apiKey">>;

type StartTrust = TrustOutcome & { readonly workspace?: WorkspaceWrite };

/** What `codexProfileWorkspace` was asked with: another profile's is asked for again. */
function madeFrom({ command, args, env }: AgentProfile): string {
	return JSON.stringify([command, args, [...env]]);
}

/**
 * Whether this Codex can be kept out of an untrusted folder. One that could not
 * be asked is taken for one that cannot, so the question of trust says what it
 * could do there.
 */
async function keepsOut(
	runtime: Runtime,
	profile: AgentProfile,
	root: string,
): Promise<boolean> {
	if (!canKeepOut(profile)) return false;
	try {
		return (
			(await codexProfileWorkspace({ runtime, profile }, root)) !== undefined
		);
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
	 * What each GUI Agent's running host was started as. One an earlier DevHub
	 * started is not here (`hostStart.ts`).
	 */
	readonly #startedHere = new Map<AgentId, HostStart>();
	/** What each GUI Agent's last start was composed as: what a host started now runs. */
	readonly #composedAs = new Map<AgentId, HostStart>();
	/** As last found (`skillFor`). */
	readonly #skills = new Map<AgentId, DevhubSkill | undefined>();
	/**
	 * Each GUI Agent's trust, asked once per open in this DevHub: its
	 * conversation, which starts the CLI again on a restart, goes on with the
	 * launch's answer, so a server left out at the launch stays out and is not
	 * asked about twice.
	 */
	readonly #trustOutcomes = new Map<AgentId, Promise<StartTrust>>();
	/** The Codexes started with DevHub's permission profile, each by what of its profile that was made from (`madeFrom`). */
	readonly #onProfile = new Map<AgentId, string>();
	/** What a workspace-write sandbox of each Codex last started on another gives (`CodexNow.workspace`). */
	readonly #workspaces = new Map<AgentId, WorkspaceWrite>();

	constructor(options: AgentHostsOptions) {
		this.#options = options;
	}

	machineOfAgent(agentId: AgentId): MachineId | undefined {
		return machineOfAgent(this.#options.model(), agentId);
	}

	readonly signInOf = (machine: MachineId): TailscaleSignIn | undefined =>
		this.#options.signInOf?.(machine);

	placeOf(agentId: AgentId) {
		const place = this.#options.model().agentPlace(agentId);
		if (place === undefined) throw new AgentNotOpen(agentId);
		const { agent, workspace } = place;
		const { machine } = workspace;
		return {
			agent,
			workspace,
			machine,
			runtime: this.#options.machineRuntime(machine),
		};
	}

	agentName(agentId: AgentId): string {
		if (this.#options.model().agent(agentId) === undefined)
			throw new Error(`Agent ${agentId} is not in the model`);
		return this.#options.model().agentLabel(agentId);
	}

	async stateDirectory(at: AgentOnMachine) {
		return agentStateDirectory(
			await this.#options.machineRuntime(at.machine).home(),
			this.#options.profileTag,
			at.agentId,
		);
	}

	#trustOf(
		{ agentId, machine, root }: AgentPlace,
		profile: AgentProfile,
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
		const name = this.agentName(agentId);
		const runtime = this.#options.machineRuntime(machine);
		const run = this.#options.folderTrust
			.check(
				runtime,
				root,
				{ kind: "agent", agentId, name },
				{
					cli: kind,
					partial: canStartWithout(profile),
					keepsOut: () => keepsOut(runtime, profile, root),
					env: Object.fromEntries(profile.env),
				},
				gone,
			)
			.then(async (outcome): Promise<StartTrust> => {
				const startsWithout = (what: string): string =>
					`「${name}」は、信頼されていない${what}を使わずに起動します。`;
				if (outcome.leftOut.length > 0) {
					this.#options.report({
						level: "info",
						summary: startsWithout(" MCP サーバー"),
						detail: `${outcome.leftOut.map(describeServer).join("、")}\n${ASKED_ON_REOPEN}`,
					});
				}
				if (outcome.programsOff.length > 0) {
					this.#options.report({
						level: "info",
						summary: startsWithout(
							"上のフォルダのフォーマッターと言語サーバー",
						),
						detail: `${outcome.programsOff.map((program) => program.name).join("、")}\n${ASKED_ON_REOPEN}`,
					});
				}
				if (outcome.keepOut.length === 0) return outcome;
				const workspace = await codexProfileWorkspace(
					{ runtime, profile },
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
	 * The one place a start is put together. The order is of what waits: a
	 * plain-text key or a machine with no shell refuses it before anything is
	 * asked; the trust can wait for the person for hours; and the secrets are
	 * placed only once nothing waits any more, for a delivery file is swept after
	 * `SWEEP_MINUTES`.
	 *
	 * The CLI's variables, the later over the earlier: its machine's shell for
	 * it (`agentShellEnvironment`), the profile's own with what trust adds,
	 * those of its structured mode, and its account's (`how.on`).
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
		const cli = underShell(withEnvironment(plain, env), shell);
		return {
			...(apiKey === undefined ? cli : onApiKey(cli, apiKey)),
			...(Object.keys(started.secrets).length === 0
				? {}
				: { secrets: started.secrets }),
		};
	}

	/**
	 * What a turn put on Auto keeps of the person's settings, for a Codex whose
	 * thread will not say it.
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
					{ runtime: this.#options.machineRuntime(machine), profile },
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
		const agent = { ...at, profileId: profile.id };
		this.#options.startsOnApi?.(agent);
		return {
			env: accountsHere(profile.kind, at.machine)
				? this.#options.claudeLaunchEnv?.(
						agent,
						pickedSession({ kind: "claude", args: plain.args }),
					)
				: undefined,
			apiKey: await this.#options.claudeBackend?.(at),
		};
	}

	#noted(at: AgentPlace, profile: AgentProfile): HostStart {
		const start = {
			profile,
			account: accountsHere(profile.kind, at.machine)
				? this.#options.claudeAccount?.({ ...at, profileId: profile.id })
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
	 * The CLI of an Agent that has a host, on the session `session` picks: for
	 * every start but the first.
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
	 * A process beside the Agent's, forked off its session (a side question's). It
	 * is no session of DevHub's, so it has neither the Agent's ssh nor its context
	 * (`inSession`).
	 */
	async forked(
		at: AgentPlace,
		profile: AgentProfile,
		sessionId: SessionId,
		args: NonNullable<HostedStart["args"]>,
	): Promise<ComposedFork> {
		let beside: BesideAgent | undefined;
		const cli = await this.#composed(at, profile, {
			session: forkArgs(sessionId),
			slot: undefined,
			args,
			on: async () => {
				beside = billedByDevhub(profile.kind)
					? await this.#options.claudeBeside?.({ ...at, profileId: profile.id })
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
		{ agentId, machine }: AgentOnMachine,
		profile: AgentProfile,
	): Promise<ProfileProcess> {
		const runtime = () => this.#options.machineRuntime(machine);
		const started = await profileProcess(profile, runtime);
		const account = accountsHere(profile.kind, machine)
			? this.#options.claudeAccountEnv?.({ agentId, profileId: profile.id })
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

	hosted(
		at: AgentPlace,
		directory: string,
		{ secrets, ...cli }: AgentSessionCommand,
	): AgentSessionCommand {
		return this.inSession(at, hostSessionCommand(directory, cli, secrets));
	}

	inSession(at: AgentPlace, command: AgentSessionCommand): AgentSessionCommand {
		return withContext(
			withEnvironment(command, this.#options.sshEnvironment?.(at)),
			this.#options.sessionContext?.(at.agentId),
		);
	}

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

	codexNow(at: AgentPlace, profile: AgentProfile): CodexNow {
		return {
			instructions: this.#codexInstructions(at, profile),
			profiles: this.#onProfile.has(at.agentId),
			workspace: this.#workspaces.get(at.agentId),
		};
	}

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
	 * None is known of an Agent closed while its host started (`forget`), which
	 * has no next start.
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
