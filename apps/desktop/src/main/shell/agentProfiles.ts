/**
 * The profiles Agents are started from: which there are, what a launch from
 * one runs on a machine, and which one an Agent can be switched to. Whether a
 * profile can start a session now is `profileUsability.ts`'s; starting and
 * switching are the controller's.
 */

import type {
	AgentProfileWire,
	AgentProfilesWire,
} from "../../ipc/appShell.js";
import type { SessionId, AgentId } from "../../model/ids.js";
import {
	type AgentProfile,
	ORCHESTRATOR_LAUNCH_ID,
	isFollowedKind,
} from "../../model/agentProfile.js";
import {
	workspaceLocation,
	type WorkspaceLocation,
	type RequestedLocation,
} from "../../model/location.js";
import type { ProfileLeft } from "../../model/profileChoices.js";
import { workspaceGone } from "./agentConversations.js";
import type { MachineId } from "../../model/machineId.js";
import { openAgent } from "./openNamed.js";
import type { AgentProfileResolution } from "../../model/intents.js";
import type { AppModel } from "../../model/appModel.js";
import type { Config } from "../../model/config.js";
import type { ConfiguredAgentProfile } from "../../model/configTables/agentProfiles.js";
import {
	errorWireAt,
	NamedFailure,
	namedFailureAt,
	withReason,
} from "../../model/failure.js";
import { agentProfilesWire } from "../../model/wire.js";
import { offeredProfiles } from "../../model/purposeUsability.js";
import { bothRead, type Reason, Refusal } from "../../model/refusal.js";
import { runtimeFor } from "../runtime/registry.js";
import { resolveAgentProfile } from "./agentProfileCommand.js";
import { sessionPresent } from "../agent/conversation/resume.js";
import { resumeArgs, withSession } from "../agent/conversation/sessionArgs.js";
import { obstacleSaid } from "../../model/resumeObstacle.js";
import { type AgentProfileChoice } from "../../model/profileChoices.js";
import { isCliName, withCliDefaults } from "../../model/cliDefaults.js";
import { withCommandAsks } from "../../model/commandAsk.js";
import type { SettingsUnavailableRuntimeWire } from "../../ipc/settings.js";
import { agentCliMissing } from "../../model/runtimeMissing.js";
import { resolveAgentPrograms } from "./runtimes.js";
import {
	type TailscaleSignIn,
	untilSignInStands,
} from "../runtime/tailscaleCheck.js";
import { toDomainProfile } from "./domainProfile.js";
import { orchestratorLaunchProfile } from "../../model/orchestratorLaunch.js";
import { type Purpose, PURPOSES } from "../../model/orchestratorPurposes.js";
import {
	modelKindProblem,
	switchedModel,
	type StartModel,
	withModel,
	claudeModel,
} from "../../model/agentModel.js";
import { AgentNotOpen } from "../../model/notOpen.js";

/**
 * A profile as a command reads it: the agent picker's own row, with what the
 * settings say of it, what its plan has left and what lists it.
 */
export interface TellProfile
	extends AgentProfileWire,
		Pick<ConfiguredAgentProfile, "description" | "hidden" | "bare">,
		ProfileLeft {
	/** The purposes (`[orchestrator.purposes]`: DevHub's own launches) that list it. */
	readonly purposes?: readonly Purpose[];
}

/**
 * What a switch of profile (`agent restart <a> --profile <p>`) did besides
 * the restart, for its answer to say: whether the conversation went on, and
 * the model it runs on now.
 */
export interface TellSwitchedProfile {
	/**
	 * `carried`: the CLI resumed its session. `none`: it had none yet, so
	 * it starts afresh. `acp`: an ACP agent, handed its session in the
	 * handshake where it offers `session/resume` (the conversation says when
	 * it does not). `unfollowed`: the person's own command, which has no
	 * session: it runs from the beginning.
	 */
	readonly conversation: "carried" | "none" | "acp" | "unfollowed";
	/** The model it starts on (Claude only): the new profile's. */
	readonly model?: StartModel["name"];
	/** The model chosen for it before, not carried over. */
	readonly dropped?: NonNullable<AgentProfile["chosenModel"]>;
}

export interface AgentProfilesPorts {
	readonly config: () => Config;
	/** The model as it is when asked. */
	readonly model: () => AppModel;
	/** The session an Agent's conversation is in; none yet: undefined. */
	readonly session: (agentId: AgentId) => Promise<SessionId | undefined>;
	/** The model a Claude session was given over its profile's. */
	readonly sessionModel: (session: SessionId) => string | undefined;
	/** What the profile's plan has left, as last read. */
	readonly left: (profileId: string, kind: string) => ProfileLeft;
	/** The PATH this Mac looks a command up in. */
	readonly searchPath: () => string;
	/** Why a command was not found. */
	readonly missing: (resolved: SettingsUnavailableRuntimeWire) => Reason;
	/** The Tailscale sign-in a machine is held for, while one stands. */
	readonly signInOf: (machine: MachineId) => TailscaleSignIn | undefined;
}

/** A profile no launch can run, with why. */
export interface ProfileSaid {
	readonly kind: "failed";
	readonly code: "agent_profile_unavailable";
	readonly reason: Reason;
}

/** No profile of the settings has the id. */
export function noSuchProfile(profileId: string): Refusal {
	return new Refusal(
		`'${profileId}' というエージェントのプロファイルはありません。`,
	);
}

export class AgentProfiles {
	readonly #ports: AgentProfilesPorts;

	constructor(ports: AgentProfilesPorts) {
		this.#ports = ports;
	}

	/**
	 * The profiles the person's pickers and menus offer: a `hidden` one is
	 * left out (it is for `[orchestrator.purposes]` and the orchestrator's own
	 * starts). `all`: every one, for `devhub --tell profile list`.
	 */
	wire(all = false): AgentProfilesWire {
		const config = this.#ports.config();
		return agentProfilesWire(
			(all
				? config.agent_profiles
				: offeredProfiles(config.agent_profiles)
			).map((profile) => toDomainProfile(profile)),
		);
	}

	/**
	 * Of those offered, each whose command is not on this machine, by id: why
	 * it cannot start and how to get the command, by the lookup its launch
	 * does. What every list a new Agent is chosen from says on its row.
	 */
	async missingHere(): Promise<Readonly<Record<string, string>>> {
		const offered = offeredProfiles(this.#ports.config().agent_profiles);
		const programs = await resolveAgentPrograms(
			offered,
			this.#ports.searchPath(),
		);
		return Object.fromEntries(
			offered.flatMap(({ id, command }) =>
				programs[id]?.kind === "unavailable"
					? [[id, agentCliMissing(command)]]
					: [],
			),
		);
	}

	/**
	 * Those a new Agent in `location` may start from, each whose command is
	 * not on this machine with that said (`missingHere`). One on another
	 * machine is looked up there as it starts: a list does not wait for a
	 * network.
	 */
	async offeredIn(location: WorkspaceLocation | undefined): Promise<
		readonly {
			readonly id: string;
			readonly label: string;
			readonly problem?: string;
		}[]
	> {
		const missing: Readonly<Record<string, string>> =
			location?.kind === "local" ? await this.missingHere() : {};
		return this.wire().profiles.map(({ id, displayName }) => {
			const problem = missing[id];
			return {
				id,
				label: displayName,
				...(problem === undefined ? {} : { problem }),
			};
		});
	}

	/**
	 * Every profile as `devhub --tell profile list` says it: the agent
	 * picker's own rows (`wire`), so a row there and a line here cannot
	 * disagree about a profile's default mode.
	 */
	listed(): readonly TellProfile[] {
		const { agent_profiles, orchestrator } = this.#ports.config();
		return this.wire(true).profiles.map((profile) => {
			const { description, hidden, bare } =
				agent_profiles.find((one) => one.id === profile.id) ?? {};
			const purposes = PURPOSES.filter((purpose) =>
				(orchestrator.purposes[purpose] ?? []).includes(profile.id),
			);
			return {
				...profile,
				...(bare === true ? { bare } : {}),
				...(description === undefined ? {} : { description }),
				...(hidden === true ? { hidden } : {}),
				...(purposes.length === 0 ? {} : { purposes }),
				...this.#ports.left(profile.id, profile.kind),
			};
		});
	}

	/** Why no session of `profileId` could start at `location`, to an Agent that asked; undefined: one could. */
	async problemAt(
		location: WorkspaceLocation,
		profileId: string,
	): Promise<string | undefined> {
		const resolved = await this.resolvedOn(location, profileId, [], undefined);
		return resolved.kind === "failed" ? resolved.reason.message : undefined;
	}

	/** The model a switch to `profileId` starts on (`switchedModel`). */
	switchedModel(profileId: string): string | undefined {
		const configured = this.configured(profileId);
		return configured === undefined
			? undefined
			: switchedModel(
					configured.kind,
					configured.args,
					this.#ports.config().agents.claude.model,
				);
	}

	/**
	 * A profile by id, as a launch reads it: one of the settings', or the
	 * orchestrator's own (`ORCHESTRATOR_LAUNCH_ID`), made from `[orchestrator]
	 * model`, `effort` and `env` (`orchestratorLaunchProfile`).
	 */
	configured(profileId: string): ConfiguredAgentProfile | undefined {
		if (profileId === ORCHESTRATOR_LAUNCH_ID)
			return orchestratorLaunchProfile(
				this.#ports.config().orchestrator,
				this.#ports.config().agent_profiles,
			);
		return this.#ports
			.config()
			.agent_profiles.find((profile) => profile.id === profileId);
	}

	/**
	 * What a launch from `profileId` is asked to run: the configured profile
	 * with its arguments, session and model, its command not looked up.
	 */
	forLaunch(
		profileId: string,
		extraArgs: readonly string[],
		resume: SessionId | undefined,
		started: StartModel | undefined,
	):
		| {
				readonly kind: "configured";
				readonly profile: ConfiguredAgentProfile;
				readonly chosenModel: string | undefined;
		  }
		| ProfileSaid {
		const configured = this.configured(profileId);
		if (!configured) {
			return {
				kind: "failed",
				code: "agent_profile_unavailable",
				reason: bothRead(
					`「${profileId}」というエージェントプロファイルはありません。`,
				),
			};
		}
		if (resume !== undefined && !isFollowedKind(configured.kind)) {
			return {
				kind: "failed",
				code: "agent_profile_unavailable",
				reason: bothRead(
					`「${configured.display_name}」は ${configured.kind} プロファイルで、再開できるセッションがありません。`,
				),
			};
		}
		let model = started?.name;
		const kindProblem =
			model === undefined
				? undefined
				: modelKindProblem(configured.kind, configured.id);
		// What this start chose (`--model`), not one it carries on — a resumed
		// session's, the task's, the orchestrator's for its forks: the one the
		// Agent was given (`AgentProfile.chosenModel`).
		const chosenModel = started?.chosen === true ? started.name : undefined;
		// A resumed session goes on on the model it ran on, when it was given
		// one over its profile's (`session-meta.json`): every way back to it —
		// the picker, `agent resume`, Reopen Closed — keeps it.
		if (
			model === undefined &&
			resume !== undefined &&
			configured.kind === "claude"
		)
			model = this.#ports.sessionModel(resume);
		if (kindProblem !== undefined) {
			return {
				kind: "failed",
				code: "agent_profile_unavailable",
				reason: bothRead(kindProblem),
			};
		}
		// A resumed launch picks its session in place of any the profile's own
		// arguments pick (`withSession`), so its record says exactly one; a
		// launch that chose a model, its model in place of the profile's
		// (`withModel`).
		const given = [...configured.args, ...extraArgs];
		const chosen = model === undefined ? given : withModel(given, model);
		const args = this.#startArgs(
			configured.kind,
			chosen,
			resume !== undefined,
			configured.advisor,
			configured.bare === true,
		);
		return {
			kind: "configured",
			profile: {
				...configured,
				args:
					resume === undefined
						? args
						: withSession(
								configured.kind,
								args,
								resumeArgs(configured.kind, resume),
							),
			},
			chosenModel,
		};
	}

	/**
	 * Put each Agent an earlier run left without starting on the profile its
	 * next launch would run, as any Agent that has not started is: its
	 * conversation is opened from that before it is tried again. The state file
	 * has only what it was asked for with (`AgentStateRecord.not_started`).
	 */
	profileUnstarted(): void {
		const model = this.#ports.model();
		for (const { id, profile, ask } of model.agents) {
			if (ask === undefined) continue;
			const asked = this.forLaunch(
				profile.id,
				ask.extraArgs,
				ask.resume,
				ask.model,
			);
			// One whose profile is not to be had is told so when it is tried.
			if (asked.kind === "configured" && asked.profile.kind === profile.kind)
				model.switchAgentProfile(
					id,
					toDomainProfile(asked.profile, asked.chosenModel),
				);
		}
	}

	/**
	 * The profile as a launch on `location`'s machine runs it: the command
	 * resolved there, with the session it resumes, if it resumes one.
	 */
	async resolvedOn(
		location: WorkspaceLocation,
		profileId: string,
		extraArgs: readonly string[],
		resume: SessionId | undefined,
		started?: StartModel,
	): Promise<
		Extract<AgentProfileResolution, { kind: "resolved" }> | ProfileSaid
	> {
		const asked = this.forLaunch(profileId, extraArgs, resume, started);
		if (asked.kind === "failed") return asked;
		const runtime = runtimeFor(location);
		// The lookup is a command on the machine: one held for a Tailscale
		// sign-in does not answer it until the person signs in. Its command is
		// then as the settings have it.
		const race = await untilSignInStands(
			runtime.id,
			this.#ports.signInOf,
			resolveAgentProfile(runtime, asked.profile, [], this.#ports.searchPath()),
		);
		if (race.kind === "held") {
			return {
				kind: "resolved",
				profile: toDomainProfile(asked.profile, asked.chosenModel),
			};
		}
		const resolved = race.value;
		if (resolved.kind === "unavailable") {
			return {
				kind: "failed",
				code: "agent_profile_unavailable",
				reason: this.#ports.missing(resolved),
			};
		}
		return {
			kind: "resolved",
			profile: toDomainProfile(resolved.profile, asked.chosenModel),
		};
	}

	/**
	 * The command a launch from `profileId` in `place` would run, for reading
	 * the sessions its CLI keeps there — refused for the reason that launch
	 * is, but as what was asked for: nothing was started, the sessions were
	 * not read.
	 */
	async forSessions(place: RequestedLocation, profileId: string) {
		const location = workspaceLocation(place);
		const resolution = await this.resolvedOn(
			location,
			profileId,
			[],
			undefined,
		);
		if (resolution.kind === "failed") {
			throw new NamedFailure(
				withReason(errorWireAt("sessions_unreadable"), resolution.reason),
			);
		}
		return { runtime: runtimeFor(location), profile: resolution.profile };
	}

	/**
	 * The arguments a session of a `kind` profile starts with: `args` and,
	 * for Claude and Codex, what they leave out of `[agents.<cli>]`
	 * (`withCliDefaults`), so every session is on a model, an effort and a
	 * permission mode DevHub names. A resumed session keeps the model it ran
	 * on, so only its effort and mode are filled in. Claude is also given the
	 * commands it asks before (`withCommandAsks`), but for a bare session,
	 * which runs none.
	 */
	#startArgs(
		kind: string,
		args: readonly string[],
		resumes: boolean,
		advisor: string | undefined,
		bare: boolean,
	): readonly string[] {
		if (!isCliName(kind)) return args;
		const start = this.#ports.config().agents[kind];
		const started = withCliDefaults(kind, args, {
			...(resumes ? { effort: start.effort, mode: start.mode } : start),
			...(advisor === undefined ? {} : { advisor }),
		});
		return kind === "claude" && !bare
			? withCommandAsks(
					started,
					this.#ports.config().agents.ask_before_commands,
				)
			: started;
	}

	/**
	 * The arguments of the profile an Agent was started from, as configured:
	 * what new sessions of it name before `[agents.<cli>]` fills the rest.
	 * `undefined` once the settings have that profile no longer: it starts
	 * nothing new.
	 */
	argsOf(agentId: AgentId): readonly string[] | undefined {
		const agent = this.#ports.model().agent(agentId);
		if (agent === undefined) throw new AgentNotOpen(agentId);
		return this.configured(agent.profile.id)?.args;
	}

	/**
	 * The profiles Agent `agentId` can be switched to: every configured
	 * profile of its CLI, its own first marked current, each with what it is
	 * for and what its CLI's plan has left as last read (`profileLeft`, as
	 * `profile list` says it; nothing is asked for this). Another CLI's are
	 * not offered: a session goes on only under the CLI that keeps it.
	 */
	choicesFor(agentId: string): readonly AgentProfileChoice[] {
		const agent = openAgent(this.#ports.model(), agentId);
		// The Orchestrator runs from `[orchestrator]`, not from a profile.
		if (agent.profile.id === ORCHESTRATOR_LAUNCH_ID) return [];
		const kind = agent.profile.kind;
		return this.#ports
			.config()
			.agent_profiles.filter(
				(profile) =>
					profile.kind === kind &&
					(profile.bare === true) === agent.profile.bare &&
					(profile.hidden !== true || profile.id === agent.profile.id),
			)
			.map((profile) => {
				return {
					id: profile.id,
					label: profile.display_name,
					current: profile.id === agent.profile.id,
					...(profile.description === undefined
						? {}
						: { description: profile.description }),
					left: this.#ports.left(profile.id, profile.kind),
				};
			});
	}

	/**
	 * Switch Agent `agentId` to the profile `profileId` of the same CLI:
	 * its CLI started again on the same session from that profile, the
	 * Agent, its pane and its conversation kept (`restart_agent` with a
	 * profile). Everything that refuses it is said here, before anything is
	 * asked or touched: no such profile, a profile of another CLI (a new
	 * Agent is the way to that one), a bare profile for one that is not or
	 * the other way, and a session the new profile's CLI does not keep where
	 * the old one's does. Its session is asked of the CLI's store now, by
	 * its id, never on a draw.
	 */
	async toSwitchTo(
		agentId: string,
		profileId: string,
	): Promise<{ readonly profile: AgentProfile } & TellSwitchedProfile> {
		const agent = openAgent(this.#ports.model(), agentId);
		const name = agent.name;
		if (agent.profile.id === ORCHESTRATOR_LAUNCH_ID)
			throw namedFailureAt(
				"agent_profile_unavailable",
				"Orchestrator はプロファイルではなく、設定の Orchestrator にあるモデル・Effort・環境で動くため、プロファイルは切り替えられません。",
			);
		const configured = this.configured(profileId);
		if (configured === undefined || profileId === ORCHESTRATOR_LAUNCH_ID)
			throw namedFailureAt(
				"agent_profile_unavailable",
				`「${profileId}」というエージェントプロファイルはありません。`,
			);
		if (configured.kind !== agent.profile.kind)
			throw namedFailureAt(
				"agent_profile_unavailable",
				obstacleSaid({
					kind: "profile_cli_mismatch",
					profile: configured.display_name,
					ran: agent.profile.kind,
					runs: configured.kind,
				}),
			);
		if ((configured.bare === true) !== agent.profile.bare)
			throw namedFailureAt(
				"agent_profile_unavailable",
				configured.bare === true
					? `「${configured.display_name}」はツールのない素のセッションのプロファイルで、「${name}」の会話はツールを使うため切り替えられません。新しいエージェントを始めてください。`
					: `「${name}」はツールのない素のセッションで、「${configured.display_name}」はツールを使うプロファイルのため切り替えられません。新しいエージェントを始めてください。`,
			);
		const workspace = this.#ports.model().workspaceForAgent(agent.id);
		if (workspace === undefined) throw workspaceGone(name);
		// The session its conversation is in. None yet: it starts afresh.
		const session = isFollowedKind(agent.profile.kind)
			? await this.#ports.session(agent.id)
			: undefined;
		// The new profile's model, never the one the session ran on: a
		// resumed Claude session keeps its transcript's model unless
		// `--model` names one, so the profile's own (else `[agents.claude]`'s)
		// is named. A model chosen for the Agent before (`--model`) was a
		// choice over the old profile's and is not carried over.
		const model = switchedModel(
			configured.kind,
			configured.args,
			this.#ports.config().agents.claude.model,
		);
		const resolved = await this.resolvedOn(
			workspace.location,
			profileId,
			[],
			session,
			model === undefined ? undefined : { name: model, chosen: false },
		);
		if (resolved.kind === "failed")
			throw new NamedFailure(
				withReason(errorWireAt(resolved.code), resolved.reason),
			);
		if (session !== undefined) {
			// Two profiles of one CLI can keep their sessions in two places
			// (a CODEX_HOME of its own): refused when the new one's store does
			// not have it and the old one's does. Neither having it says
			// nothing: the CLI is asked at its start. The Claude accounts are
			// one store: a session of one is there for each.
			const runtime = runtimeFor(workspace.location);
			const folder = workspace.root;
			if (
				!(await sessionPresent(runtime, resolved.profile, folder, session)) &&
				(await sessionPresent(runtime, agent.profile, folder, session))
			)
				throw namedFailureAt(
					"agent_profile_unavailable",
					`「${configured.display_name}」の ${configured.kind} はセッションを別の場所に保存していて、「${name}」の会話がそこにないため切り替えられません。そのプロファイルで始めるには新しいエージェントを始めてください。`,
				);
		}
		const dropped = agent.profile.chosenModel;
		return {
			profile: resolved.profile,
			conversation:
				// Opened again by the ACP handshake (`session/resume`), where
				// the CLI offers it: the conversation says when it does not.
				agent.presentation === "gui" &&
				agent.profile.kind !== "claude" &&
				agent.profile.kind !== "codex"
					? "acp"
					: !isFollowedKind(agent.profile.kind)
						? "unfollowed"
						: session === undefined
							? "none"
							: "carried",
			...(model === undefined ? {} : { model }),
			...(dropped === undefined || dropped === model ? {} : { dropped }),
		};
	}

	/** The model profile `profileId`'s arguments name as configured now (`--tell agent list`, to say where an Agent's came from). */
	profileModel(profileId: string): string | undefined {
		const configured = this.configured(profileId);
		return configured && claudeModel(configured);
	}
}
