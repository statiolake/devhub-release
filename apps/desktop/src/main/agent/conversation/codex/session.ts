/**
 * What the conversation's thread runs with: the model, effort and mode chosen
 * here over the thread's own, the choices app-server listed, and what the next
 * turn is started with.
 */

import type { UserInput } from "./protocol/v2/UserInput.js";
import type { TurnStartParams } from "./protocol/v2/TurnStartParams.js";
import {
	MODE_TURNS,
	modeOf,
	reviewerOf,
	NOTHING_MORE,
	WORKSPACE_PROFILE,
	withWorkspace,
	type WorkspaceWrite,
} from "./modes.js";
import type { ModelChoice, SkillChoice } from "./decode.js";
import type { TranscriptWriter } from "../transcriptWriter.js";
import { sessionCommands } from "../../../../model/devhubCommands.js";
import type { GoalControls } from "../../../../model/goal.js";
import {
	EMPTY_SESSION,
	modelSettings,
	type SessionFacts,
	type SettingName,
} from "../../../../model/conversation.js";

/**
 * `turn/start`, with the experimental field that names a permission profile
 * in place of a sandbox policy; the vendored types are the stable surface's.
 */
export type TurnStart = TurnStartParams & { readonly permissions?: string };

type Chosen = Record<SettingName, string | undefined>;

interface ThreadDefaults extends Readonly<Chosen> {
	readonly model: string;
	readonly cwd: string;
	/** Undefined unless it opened on a workspace-write one. */
	readonly workspace: WorkspaceWrite | undefined;
}

/** Without the punctuation a sentence puts after one. */
function mentions(text: string): ReadonlySet<string> {
	return new Set(
		[...text.matchAll(/(?:^|\s)\$([\w:-]+(?:\.[\w:-]+)*)/gu)].map(
			(match) => match[1]!,
		),
	);
}

type Listing =
	| {
			readonly state: "listing" | "listed";
			readonly models: readonly ModelChoice[];
	  }
	| { readonly state: "failed"; readonly reason: string };

const NOTHING_LISTED: Listing = { state: "listing", models: [] };

const WORKSPACE_UNREAD =
	"Codex の [sandbox_workspace_write] (書き込める追加のフォルダ、ネットワークなど) を読めていないため、自動に切り替えても使われません。セッションを再起動すると読み直します。";

/** A thread's goal is app-server's own. */
const GOALS: GoalControls = { by: "cli", pause: true, budget: true };

export class CodexSession {
	private readonly chosen: Chosen = {
		model: undefined,
		effort: undefined,
		mode: undefined,
	};

	/**
	 * The model the main thread's running turn was rerouted to. It belongs to that
	 * turn: the next `turn/start` and a model chosen here both drop it, and the
	 * turn that is rerouted again says so again.
	 */
	private rerouted: string | undefined;

	private defaults: ThreadDefaults | undefined;

	/** The server was greeted so that a turn can name `WORKSPACE_PROFILE`. */
	private profiles = false;

	private skills: readonly SkillChoice[] = [];

	/**
	 * Hidden models are listed too, since a thread may be on one (a resumed thread
	 * keeps the model it was on); the picker offers them only then.
	 */
	private listing: Listing = NOTHING_LISTED;

	constructor(
		private readonly writer: TranscriptWriter,
		/** `CodexNow.workspace`. */
		private readonly readAtStart: () => WorkspaceWrite | undefined,
	) {}

	serverReplaced(): void {
		this.listing = NOTHING_LISTED;
	}

	greeted(profiles: boolean): void {
		this.profiles = profiles;
	}

	/**
	 * The thread says it where it opened on that sandbox, else what was read as
	 * Codex was started; undefined: not read, and Auto says so (`facts`).
	 * `docs/agent-gui.md` says why a turn on Auto needs it.
	 */
	private workspace(): WorkspaceWrite | undefined {
		return this.defaults?.workspace ?? this.readAtStart();
	}

	opened(defaults: ThreadDefaults): void {
		this.rerouted = undefined;
		this.defaults = defaults;
	}

	modelsListed(page: readonly ModelChoice[], more: boolean): void {
		this.listing = {
			state: more ? "listing" : "listed",
			models: [
				...(this.listing.state === "failed" ? [] : this.listing.models),
				...page,
			],
		};
	}

	modelsUnlisted(reason: string): void {
		this.listing = { state: "failed", reason };
	}

	skillsListed(skills: readonly SkillChoice[]): void {
		this.skills = skills;
	}

	reroutedTo(model: string): void {
		this.rerouted = model;
	}

	/** What a turn was started with is what the next one starts with too. */
	turnStartedWith(params: TurnStart): void {
		this.rerouted = undefined;
		if (params.model != null) this.chosen.model = params.model;
		if (params.effort != null) this.chosen.effort = params.effort;
		const mode = modeOf(params.approvalPolicy ?? null, {
			type:
				params.permissions === WORKSPACE_PROFILE
					? "workspaceWrite"
					: (params.sandboxPolicy?.type ?? null),
		});
		if (mode !== undefined) this.chosen.mode = mode;
	}

	skillsIn(text: string): readonly UserInput[] {
		const named = mentions(text);
		return this.skills
			.filter((skill) => named.has(skill.name))
			.map((skill) => ({ type: "skill", name: skill.name, path: skill.path }));
	}

	forTurn(): Pick<
		TurnStart,
		| "approvalsReviewer"
		| "model"
		| "effort"
		| "approvalPolicy"
		| "sandboxPolicy"
		| "permissions"
	> {
		const mode = MODE_TURNS.find(
			(candidate) => candidate.id === this.chosen.mode,
		);
		// The server's workspace-write default is shown as Auto. Route its
		// approvals to the reviewer while preserving its configured sandbox.
		const approvalsReviewer =
			mode?.approvalsReviewer ?? reviewerOf(this.defaults?.mode);
		return {
			approvalsReviewer,
			...(this.chosen.model === undefined ? {} : { model: this.chosen.model }),
			...(this.chosen.effort === undefined
				? {}
				: { effort: this.chosen.effort }),
			...(mode === undefined
				? {}
				: {
						approvalPolicy: mode.approvalPolicy,
						...(this.profiles && mode.sandboxPolicy.type === "workspaceWrite"
							? { permissions: WORKSPACE_PROFILE }
							: {
									sandboxPolicy: withWorkspace(
										mode.sandboxPolicy,
										this.workspace() ?? NOTHING_MORE,
									),
								}),
					}),
		};
	}

	/**
	 * Codex keeps no setting on the thread: model, effort and mode travel on
	 * each `turn/start`, so choosing one writes nothing. The choice is held
	 * here, shown at once (`configure` publishes the session), and carried by
	 * the next `turn/start`, whose `sent` makes it survive a replay.
	 */
	choose(which: SettingName, id: string): void {
		this.chosen[which] = id;
		if (which === "model") {
			this.chosen.effort = undefined;
			this.rerouted = undefined;
		}
	}

	facts(
		thread: Pick<SessionFacts, "agentVersion" | "sessionId" | "canRewind">,
	): SessionFacts {
		const model = this.rerouted ?? this.chosen.model ?? this.defaults?.model;
		const { listing } = this;
		const models = listing.state === "listed" ? listing.models : [];
		const listed = models.find((candidate) => candidate.model === model);
		const notListed =
			listing.state === "failed"
				? {
						unchangeable: `${this.writer.program} はモデルを一覧できませんでした: ${listing.reason}`,
					}
				: {};
		const settings = modelSettings(
			this.writer.program,
			{
				inUse: model,
				choice: listed?.model,
				choices:
					listing.state === "listed"
						? models
								.filter(
									(candidate) => !candidate.hidden || candidate === listed,
								)
								// Read by the name the thread reports, in the list and as the
								// current value alike; Codex's display name goes beside it.
								.map((candidate) => ({
									id: candidate.model,
									label: candidate.model,
									detail: candidate.displayName,
									...(candidate.isDefault
										? { builtInDefault: true as const }
										: {}),
								}))
						: undefined,
			},
			{
				// What the next turn runs at: the effort chosen here, else the
				// thread's own while its model is the one it opened with, else the
				// model's default, which `model/list` names (a turn given no
				// effort runs at it).
				current:
					this.chosen.effort ??
					(this.chosen.model === undefined
						? this.defaults?.effort
						: undefined) ??
					listed?.defaultEffort,
				choices: listed?.efforts.map((effort) => ({
					id: effort,
					label: effort,
					...(effort === listed.defaultEffort
						? { builtInDefault: true as const }
						: {}),
				})),
			},
		);
		const unread =
			this.defaults !== undefined &&
			!this.profiles &&
			this.workspace() === undefined;
		return {
			...EMPTY_SESSION,
			agentVersion: thread.agentVersion,
			sessionId: thread.sessionId,
			cwd: this.defaults?.cwd,
			canRewind: thread.canRewind,
			goals: GOALS,
			aside: { way: "request", tools: "read" },
			model: { ...settings.model, ...notListed },
			effort: { ...settings.effort, ...notListed },
			mode: {
				current: this.chosen.mode ?? this.defaults?.mode,
				choices: MODE_TURNS.map((mode) => ({
					id: mode.id,
					label: mode.label,
					...(mode.sandboxPolicy.type === "workspaceWrite" && unread
						? { detail: WORKSPACE_UNREAD }
						: {}),
				})),
			},
			commands: [
				...sessionCommands(
					[],
					["model", "effort", "approvals", "resume", "restart", "mcp"],
					GOALS,
				),
				...this.skills.map((skill) => ({
					trigger: "$" as const,
					name: skill.name,
					description: skill.description,
					argumentHint: undefined,
					route: "message" as const,
				})),
			],
		};
	}
}
