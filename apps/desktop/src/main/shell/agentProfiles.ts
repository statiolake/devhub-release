/**
 * The profiles Agents are started from: which there are, what a launch from
 * one runs on a machine, and which one an Agent can be switched to. Whether a
 * profile can start a session now is `profileUsability.ts`'s; starting and
 * switching are the controller's.
 */

import { RUNS_ON } from "../../model/conversation.js";
import type { CliSession } from "../../model/draft.js";
import type {
	AgentProfileWire,
	AgentProfilesWire,
} from "../../ipc/appShell.js";
import type { AgentId, AgentProfileId } from "../../model/ids.js";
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
	withRunsOn,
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
	carriedOver,
	chosenOf,
	namesOf,
	profileRunsOn,
	type RunsOn,
	runsOnProblems,
	type StartRunsOn,
	switchedOver,
	droppedOf,
} from "../../model/agentModel.js";
import { type OverProfile, PLAIN_ASK } from "../../model/agentLaunch.js";
import { AgentNotOpen } from "../../model/notOpen.js";
import type { OfferedProfile } from "../pane/agentPages.js";
import type { agentProgramMissing } from "./programs.js";
import type { GuiConversations } from "./agentConversations.js";
import type { AgentWiringOptions } from "./agentWiring.js";
import type { ProfileUsability } from "./profileUsability.js";

export interface TellProfile
	extends AgentProfileWire,
		Pick<ConfiguredAgentProfile, "description" | "hidden" | "bare">,
		ProfileLeft {
	/** The purposes (`[orchestrator.purposes]`: DevHub's own launches) that list it. */
	readonly purposes?: readonly Purpose[];
}

/** What a switch of profile did besides the restart, for its answer to say. */
export interface TellSwitchedProfile {
	/**
	 * `carried`: the CLI resumed its session. `none`: it had none yet, so
	 * it starts afresh. `acp`: an ACP agent, handed its session in the
	 * handshake where it offers `session/resume` (the conversation says when
	 * it does not). `unfollowed`: the person's own command, which has no
	 * session: it runs from the beginning.
	 */
	readonly conversation: "carried" | "none" | "acp" | "unfollowed";
	/** What it starts on: the new profile's. Nothing where DevHub names none. */
	readonly runsOn: RunsOn;
	/**
	 * What was chosen for it before and is no longer what it runs on: a choice
	 * over the old profile's, so not carried over.
	 */
	readonly dropped: AgentProfile["chosen"];
}

export interface AgentProfilesPorts {
	readonly config: () => Config;
	readonly model: () => AppModel;
	readonly session: GuiConversations["session"];
	/** What a session was given over its profile's (`SessionMetaKeeper.runsOver`). */
	readonly sessionRunsOver: (session: CliSession) => RunsOn | undefined;
	readonly left: ProfileUsability["profileLeft"];
	readonly searchPath: () => string;
	readonly missing: typeof agentProgramMissing;
	readonly signInOf: NonNullable<AgentWiringOptions["signInOf"]>;
}

type FailedProfile = Extract<AgentProfileResolution, { kind: "failed" }> & {
	readonly code: "agent_profile_unavailable";
};

const noLaunch = (why: string): FailedProfile => ({
	kind: "failed",
	code: "agent_profile_unavailable",
	reason: bothRead(why),
});

export function noSuchProfile(named: string): Refusal {
	return new Refusal(noSuchProfileWords(named));
}

export class AgentProfiles {
	readonly #ports: AgentProfilesPorts;

	constructor(ports: AgentProfilesPorts) {
		this.#ports = ports;
	}

	/** `all`: the `hidden` ones too, for `devhub --tell profile list`. */
	wire(all = false): AgentProfilesWire {
		const config = this.#ports.config();
		return agentProfilesWire(
			(all
				? config.agent_profiles
				: offeredProfiles(config.agent_profiles)
			).map((profile) => toDomainProfile(profile)),
			config.agents,
		);
	}

	/**
	 * Of those offered, each whose command is not on this machine, by id, with why
	 * and how to get it: by the lookup its launch does.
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
	 * One on another machine is looked up there as it starts: a list does not wait
	 * for a network.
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
	 * On the agent picker's own rows (`wire`), so a row there and a line of
	 * `devhub --tell profile list` cannot disagree about a profile's default mode.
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

	switchedOver(profileId: AgentProfileId): StartRunsOn {
		const configured = this.configured(profileId);
		return configured === undefined
			? {}
			: switchedOver(configured, this.#ports.config().agents);
	}

	configured(named: string): ConfiguredAgentProfile | undefined {
		return launchProfile(this.#ports.config(), named);
	}

	/**
	 * What a launch from `profileId` is asked to run: the configured profile
	 * with its arguments, session, model and effort, its command not looked up.
	 */
	forLaunch(
		profileId: AgentProfileId,
		{ extraArgs, resume, model, effort }: OverProfile,
	):
		| {
				readonly kind: "configured";
				readonly profile: ConfiguredAgentProfile;
				readonly chosen: RunsOn;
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
		const { kind } = configured;
		const kept =
			resume === undefined
				? undefined
				: this.#ports.sessionRunsOver({ cli: kind, session: resume });
		const over: StartRunsOn = {
			...(kept === undefined ? {} : carriedOver(kind, kept)),
			...(model === undefined ? {} : { model }),
			...(effort === undefined ? {} : { effort }),
		};
		const problems = runsOnProblems(
			configured,
			namesOf(over),
			this.wire(true).profiles,
		);
		if (problems.length > 0) return noLaunch(problems.join("\n"));
		const flag = isCliName(configured.kind)
			? flagWithoutValue(configured.kind, configured.args)
			: undefined;
		if (flag !== undefined)
			return noLaunch(
				`エージェントプロファイル「${configured.display_name}」の引数の最後の ${flag} に値がないため、始められません。設定で、続けて値を書くか ${flag} を消してください。`,
			);
		// This launch's own arguments come after the profile's: a CLI goes by its
		// last flag.
		const given: readonly string[] = [...configured.args, ...extraArgs];
		const args = this.#startArgs(
			configured.kind,
			isCliName(kind)
				? RUNS_ON.reduce((line, which) => {
						const one = over[which];
						return one === undefined
							? line
							: withRunsOn(kind, line, which, one.name);
					}, given)
				: given,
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
			chosen: chosenOf(over),
		};
	}

	/**
	 * Put each Agent an earlier run left without starting on the profile its next
	 * launch would run, as any Agent that has not started is: its conversation is
	 * opened from that before it is tried again.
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
					toDomainProfile(asked.profile, asked.chosen),
				);
		}
	}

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
				profile: toDomainProfile(asked.profile, asked.chosen),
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
			profile: toDomainProfile(resolved.profile, asked.chosen),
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
	 * `args` with what they leave out of `[agents.<cli>]`
	 * (`model/cliDefaults.ts`), and for Claude the commands it asks before
	 * (`withCommandAsks`), but for a bare session, which runs none.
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
	 * `undefined` once the settings have that profile no longer: it starts
	 * nothing new.
	 */
	argsOf(agentId: AgentId): readonly string[] | undefined {
		return this.configured(openAgent(this.#ports.model(), agentId).profile.id)
			?.args;
	}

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
	 * Everything that refuses the switch is said here, before anything is asked or
	 * touched. Its session is asked of the CLI's store now, by its id, never on a
	 * draw.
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
		const sessionId = isFollowedKind(agent.profile.kind)
			? await this.#ports.session(agent.id)
			: undefined;
		const over = this.switchedOver(profileId);
		const resolved = await this.resolvedOn(workspace.location, profileId, {
			extraArgs: [],
			...(sessionId === undefined ? {} : { resume: sessionId }),
			...over,
		});
		if (resolved.kind === "failed")
			throw new NamedFailure(
				withReason(errorWireAt(resolved.code), resolved.reason),
			);
		if (sessionId !== undefined) {
			// Two profiles of one CLI can keep their sessions in two places (a
			// CODEX_HOME of its own): refused when the new one's store does not
			// have it and the old one's does. Neither having it says nothing:
			// the CLI is asked at its start.
			const runtime = runtimeFor(workspace.location);
			const folder = workspace.root;
			if (
				!(await sessionPresent(
					{ runtime, profile: resolved.profile },
					folder,
					sessionId,
				)) &&
				(await sessionPresent(
					{ runtime, profile: agent.profile },
					folder,
					sessionId,
				))
			)
				throw namedFailureAt(
					"agent_profile_unavailable",
					`「${configured.display_name}」の ${configured.kind} はセッションを別の場所に保存していて、「${name}」の会話がそこにないため切り替えられません。そのプロファイルで始めるには${START_ANEW}。`,
				);
		}
		const runsOn = namesOf(over);
		return {
			profile: resolved.profile,
			conversation: isAcpKind(agent.profile.kind)
				? "acp"
				: !isFollowedKind(agent.profile.kind)
					? "unfollowed"
					: sessionId === undefined
						? "none"
						: "carried",
			runsOn,
			dropped: droppedOf(agent.profile.chosen, runsOn),
		};
	}

	/** What a new session of it starts on. */
	profileRunsOn(profileId: AgentProfileId): RunsOn {
		const configured = this.configured(profileId);
		return configured === undefined
			? {}
			: profileRunsOn(configured, this.#ports.config().agents);
	}
}
