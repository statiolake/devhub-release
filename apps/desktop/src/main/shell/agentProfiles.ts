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
import type { SessionId, AgentId, AgentProfileId } from "../../model/ids.js";
import {
	type AgentProfile,
	ORCHESTRATOR_LAUNCH_ID,
	cliNamed,
	isAcpKind,
	isFollowedKind,
	type AgentProfileKind,
} from "../../model/agentProfile.js";
import {
	workspaceLocation,
	type WorkspaceLocation,
	type RequestedLocation,
} from "../../model/location.js";
import {
	type ProfileLeft,
	type AgentProfileChoice,
} from "../../model/profileChoices.js";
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
import { agentProfilesWire } from "./snapshotWire.js";
import { offeredProfiles } from "../../model/purposeUsability.js";
import { bothRead, Refusal } from "../../model/refusal.js";
import { runtimeFor } from "../runtime/registry.js";
import { resolveAgentProfile } from "./agentProfileCommand.js";
import { sessionPresent } from "../agent/conversation/resume.js";
import { resumeArgs, withSession } from "../agent/conversation/sessionArgs.js";
import { obstacleSaid, START_ANEW } from "../../model/resumeObstacle.js";
import {
	flagWithoutValue,
	isCliName,
	withCliDefaults,
} from "../../model/cliDefaults.js";
import { withCommandAsks } from "../../model/commandAsk.js";
import { agentCliMissing } from "../../model/runtimeMissing.js";
import { resolveAgentPrograms } from "./runtimes.js";
import { untilSignInStands } from "../runtime/tailscaleCheck.js";
import { toDomainProfile } from "./domainProfile.js";
import {
	launchProfile,
	noSuchProfileWords,
	settingsProfile,
	switchChoices,
	switchProblem,
} from "../../model/configuredProfiles.js";
import {
	profilesFor,
	type Purpose,
	PURPOSES,
} from "../../model/orchestratorPurposes.js";
import {
	modelKindProblem,
	switchedModel,
	type StartModel,
	withModel,
	claudeModel,
} from "../../model/agentModel.js";
import { type OverProfile, PLAIN_ASK } from "../../model/agentLaunch.js";
import { AgentNotOpen } from "../../model/notOpen.js";
import type { OfferedProfile } from "../pane/agentPages.js";
import type { agentProgramMissing } from "./programs.js";
import type { GuiConversations } from "./agentConversations.js";
import type { AgentWiringOptions } from "./agentWiring.js";
import type { ProfileUsability } from "./profileUsability.js";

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
	readonly session: GuiConversations["session"];
	/** The model a Claude session was given over its profile's. */
	readonly sessionModel: (session: SessionId) => string | undefined;
	/** What the profile's plan has left, as last read. */
	readonly left: ProfileUsability["profileLeft"];
	/** The PATH this Mac looks a command up in. */
	readonly searchPath: () => string;
	/** Why a command was not found. */
	readonly missing: typeof agentProgramMissing;
	/** The Tailscale sign-in a machine is held for, while one stands. */
	readonly signInOf: NonNullable<AgentWiringOptions["signInOf"]>;
}

/** A profile no launch can run, with why. */
type FailedProfile = Extract<AgentProfileResolution, { kind: "failed" }> & {
	readonly code: "agent_profile_unavailable";
};

const noLaunch = (why: string): FailedProfile => ({
	kind: "failed",
	code: "agent_profile_unavailable",
	reason: bothRead(why),
});

/** No profile of the settings has the id. */
export function noSuchProfile(named: string): Refusal {
	return new Refusal(noSuchProfileWords(named));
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
	async offeredIn(
		location: WorkspaceLocation | undefined,
	): Promise<readonly OfferedProfile[]> {
		const missing: Readonly<Record<AgentProfileId, string>> =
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
		const config = this.#ports.config();
		return this.wire(true).profiles.map((profile) => {
			const { description, hidden, bare } =
				settingsProfile(config, profile.id) ?? {};
			const purposes = PURPOSES.filter((purpose) =>
				profilesFor(config.orchestrator.purposes, purpose).includes(profile.id),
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
		profileId: AgentProfileId,
	): Promise<string | undefined> {
		const resolved = await this.resolvedOn(location, profileId);
		return resolved.kind === "failed" ? resolved.reason.message : undefined;
	}

	/** The model a switch to `profileId` starts on (`switchedModel`). */
	switchedModel(profileId: AgentProfileId): string | undefined {
		const configured = this.configured(profileId);
		return configured === undefined
			? undefined
			: switchedModel(
					configured.kind,
					configured.args,
					this.#ports.config().agents.claude.model,
				);
	}

	/** A profile by id, as a launch reads it (`launchProfile`). */
	configured(named: string): ConfiguredAgentProfile | undefined {
		return launchProfile(this.#ports.config(), named);
	}

	/**
	 * What a launch from `profileId` is asked to run: the configured profile
	 * with its arguments, session and model, its command not looked up.
	 */
	forLaunch(
		profileId: AgentProfileId,
		{ extraArgs, resume, model: started }: OverProfile,
	):
		| {
				readonly kind: "configured";
				readonly profile: ConfiguredAgentProfile;
				readonly chosenModel: string | undefined;
		  }
		| FailedProfile {
		const configured = this.configured(profileId);
		if (!configured) {
			return noLaunch(noSuchProfileWords(profileId));
		}
		if (resume !== undefined && !isFollowedKind(configured.kind)) {
			return noLaunch(
				`「${configured.display_name}」: ${obstacleSaid({ kind: "cli_unresumable", cli: cliNamed(configured.kind) })}`,
			);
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
			return noLaunch(kindProblem);
		}
		const flag = isCliName(configured.kind)
			? flagWithoutValue(configured.kind, configured.args)
			: undefined;
		if (flag !== undefined)
			return noLaunch(
				`エージェントプロファイル「${configured.display_name}」の引数の最後の ${flag} に値がないため、始められません。設定で、続けて値を書くか ${flag} を消してください。`,
			);
		// A resumed launch picks its session in place of any the profile's own
		// arguments pick (`withSession`), so its record says exactly one; a
		// launch that chose a model, its model in place of the profile's
		// (`withModel`).
		// This launch's own arguments come after the profile's: a CLI goes by
		// its last flag.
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
								{ kind: configured.kind, args },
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
			const asked = this.forLaunch(profile.id, ask);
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
		profileId: AgentProfileId,
		over: OverProfile = PLAIN_ASK,
	): Promise<
		Extract<AgentProfileResolution, { kind: "resolved" }> | FailedProfile
	> {
		const asked = this.forLaunch(profileId, over);
		if (asked.kind === "failed") return asked;
		const runtime = runtimeFor(location);
		// The lookup is a command on the machine: one held for a Tailscale
		// sign-in does not answer it until the person signs in. Its command is
		// then as the settings have it.
		const race = await untilSignInStands(
			runtime.id,
			this.#ports.signInOf,
			resolveAgentProfile(runtime, asked.profile, this.#ports.searchPath()),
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
	async forSessions(place: RequestedLocation, profileId: AgentProfileId) {
		const location = workspaceLocation(place);
		const resolution = await this.resolvedOn(location, profileId);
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
		kind: AgentProfileKind,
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
		return this.configured(openAgent(this.#ports.model(), agentId).profile.id)
			?.args;
	}

	/**
	 * The profiles offered for a switch of Agent `agentId`
	 * (`switchChoices`), its own marked current, each with what it is
	 * for and what its CLI's plan has left as last read (`profileLeft`, as
	 * `profile list` says it; nothing is asked for this). Another CLI's are
	 * not offered: a session goes on only under the CLI that keeps it.
	 */
	choicesFor(agentId: AgentId): readonly AgentProfileChoice[] {
		const agent = openAgent(this.#ports.model(), agentId);
		// The Orchestrator runs from `[orchestrator]`, not from a profile.
		if (agent.profile.id === ORCHESTRATOR_LAUNCH_ID) return [];
		return switchChoices(this.#ports.config(), agent.profile).map((profile) => {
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
		agentId: AgentId,
		profileId: AgentProfileId,
	): Promise<{ readonly profile: AgentProfile } & TellSwitchedProfile> {
		const agent = openAgent(this.#ports.model(), agentId);
		const name = agent.name;
		if (agent.profile.id === ORCHESTRATOR_LAUNCH_ID)
			throw namedFailureAt(
				"agent_profile_unavailable",
				"Orchestrator はプロファイルではなく、設定の Orchestrator にあるモデル・Effort・環境で動くため、プロファイルは切り替えられません。",
			);
		const configured = settingsProfile(this.#ports.config(), profileId);
		if (configured === undefined)
			throw namedFailureAt(
				"agent_profile_unavailable",
				noSuchProfileWords(profileId),
			);
		const problem = switchProblem(agent.profile, configured);
		if (problem === "cli")
			throw namedFailureAt(
				"agent_profile_unavailable",
				obstacleSaid({
					kind: "profile_cli_mismatch",
					profile: configured.display_name,
					ran: agent.profile.kind,
					runs: configured.kind,
				}),
			);
		if (problem === "tools")
			throw namedFailureAt(
				"agent_profile_unavailable",
				configured.bare === true
					? `「${configured.display_name}」はツールのない素のセッションのプロファイルで、「${name}」の会話はツールを使うため切り替えられません。${START_ANEW}。`
					: `「${name}」はツールのない素のセッションで、「${configured.display_name}」はツールを使うプロファイルのため切り替えられません。${START_ANEW}。`,
			);
		const workspace = this.#ports.model().workspaceForAgent(agent.id);
		if (workspace === undefined) throw new AgentNotOpen(agent.id);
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
		const resolved = await this.resolvedOn(workspace.location, profileId, {
			extraArgs: [],
			...(session === undefined ? {} : { resume: session }),
			...(model === undefined ? {} : { model: { name: model, chosen: false } }),
		});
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
				!(await sessionPresent(
					{ runtime, profile: resolved.profile },
					folder,
					session,
				)) &&
				(await sessionPresent(
					{ runtime, profile: agent.profile },
					folder,
					session,
				))
			)
				throw namedFailureAt(
					"agent_profile_unavailable",
					`「${configured.display_name}」の ${configured.kind} はセッションを別の場所に保存していて、「${name}」の会話がそこにないため切り替えられません。そのプロファイルで始めるには${START_ANEW}。`,
				);
		}
		const dropped = agent.profile.chosenModel;
		return {
			profile: resolved.profile,
			conversation:
				// Opened again by the ACP handshake (`session/resume`), where
				// the CLI offers it: the conversation says when it does not.
				isAcpKind(agent.profile.kind)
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
	profileModel(profileId: AgentProfileId): string | undefined {
		const configured = this.configured(profileId);
		return configured && claudeModel(configured);
	}
}
