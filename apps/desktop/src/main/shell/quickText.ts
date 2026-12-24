/**
 * One short text step of DevHub's own, `quick_text` or the screener: which
 * profile answers it, as its CLI's one-shot mode (`orchestrator/oneShot.ts`)
 * or as a session of its own (`orchestrator/quickAsk.ts`), and the session
 * it leaves behind.
 */

import {
	type SessionId,
	agentProfileId,
	agentId as parseAgentId,
	type WorkspaceId,
	isSessionId,
	type AgentId,
} from "../../model/ids.js";
import { workspaceLocation } from "../../model/location.js";
import { kindTakes } from "../../model/agentProfile.js";
import { failureText } from "../../model/failure.js";
import type { AgentMovesPort } from "../agent/agentMoves.js";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { IntentOutcome, UserIntent } from "../../model/intents.js";
import type { LateServices } from "./lateServices.js";
import type { OwnSessions } from "./ownSessions.js";
import type { ProfileUsability } from "./profileUsability.js";
import type { AppModel } from "../../model/appModel.js";
import type { ConfiguredAgentProfile } from "../../model/configTables/agentProfiles.js";
import type { AskedAgents } from "./askedAgent.js";
import { agentShellEnvironment } from "./agentEnvironment.js";
import { profileRun, withSecretReader } from "../secrets/secretLaunch.js";
import { Refusal, type ReasonReader } from "../../model/refusal.js";
import { BARE_INSTRUCTIONS } from "../agent/conversation/bare.js";
import {
	oneShotArgs,
	oneShotReply,
	type OneShotKind,
} from "../agent/conversation/bareOneShot.js";
import { runOneShot } from "../orchestrator/oneShot.js";
import { writeFileAtomic } from "../../model/atomicFile.js";
import {
	QUICK_ASK_TIMEOUT_MS,
	quickAsk,
	withinStep,
} from "../orchestrator/quickAsk.js";
import { startOwnSession } from "../orchestrator/ownSessions.js";
import { ownSessionMeta } from "../../model/ownSessions.js";
import type { SessionMetaFile } from "../agent/conversation/sessionMetaFile.js";
import { runtimeFor } from "../runtime/registry.js";
import type { AgentProfiles } from "./agentProfiles.js";
import {
	PURPOSE_NAMES,
	purposeRow,
	type QuickStep,
} from "../../model/orchestratorPurposes.js";

export interface QuickTextPorts {
	readonly model: () => AppModel;
	readonly services: LateServices;
	readonly moves: AgentMovesPort;
	readonly profiles: Pick<AgentProfiles, "configured" | "resolvedOn">;
	readonly usability: Pick<ProfileUsability, "pickPurpose">;
	readonly ownSessions: Pick<OwnSessions, "hold" | "close">;
	readonly askForAgent: AskedAgents["ask"];
	readonly dispatch: (intent: UserIntent) => Promise<IntentOutcome>;
	/** What DevHub keeps about each CLI's sessions. */
	readonly sessions: () => Pick<SessionMetaFile, "remember">;
	/** DevHub's own folder, where a one-shot run has its own. */
	readonly userDataPath: string;
}

/** What answers a step (`#answerer`). */
type Answerer =
	/** Claude's API route (its key past the plan) is given to an Agent's host only, which a one-shot run is not. */
	| {
			readonly kind: "one-shot";
			readonly profile: ConfiguredAgentProfile;
			readonly cli: OneShotKind;
	  }
	/** A session of its own, in the leader's Workspace. */
	| {
			readonly kind: "session";
			readonly profile: ConfiguredAgentProfile;
			readonly workspaceId: WorkspaceId;
	  }
	| { readonly kind: "none"; readonly reason: Refusal };

export class QuickText {
	readonly #ports: QuickTextPorts;

	constructor(ports: QuickTextPorts) {
		this.#ports = ports;
	}

	/**
	 * One short text step, `quick_text` or the screener: the reply of the
	 * first usable profile of the step's chain (`PURPOSE_FALLBACK`);
	 * undefined: none usable. A bare profile answers as its CLI's one-shot
	 * mode (`#oneShot`); any other, as a
	 * fresh GUI session (`quickAsk.ts`).
	 */
	async ask(
		prompt: string,
		step: QuickStep = "quick_text",
	): Promise<string | undefined> {
		const found = this.#answerer(step);
		return found.kind === "none"
			? undefined
			: this.#answered(prompt, step, found);
	}

	/** `ask`, for who cannot go on without a reply: none usable is refused, with what to set and where. */
	async reply(prompt: string, step: QuickStep = "quick_text"): Promise<string> {
		const found = this.#answerer(step);
		if (found.kind === "none") throw found.reason;
		return this.#answered(prompt, step, found);
	}

	/** What `found` answers, or why it does not: within `QUICK_STEP_LONGEST_MS` either way. */
	#answered(
		prompt: string,
		step: QuickStep,
		found: Exclude<Answerer, { readonly kind: "none" }>,
	): Promise<string> {
		return withinStep(() =>
			found.kind === "one-shot"
				? this.#oneShot(prompt, step, found.profile, found.cli)
				: this.#asked(prompt, step, found),
		);
	}

	#asked(
		prompt: string,
		step: QuickStep,
		found: Extract<Answerer, { readonly kind: "session" }>,
	): Promise<string> {
		return quickAsk(
			{
				start: (question) =>
					this.#session(question, step, found.profile, found.workspaceId),
				transcript: async (agentId) => {
					return (
						await (
							await this.#ports.services.agents.conversations.of(
								parseAgentId(agentId),
							)
						).snapshot()
					).transcript;
				},
				moves: this.#ports.moves,
				close: (agentId) => {
					this.#ports.ownSessions.close(agentId);
				},
			},
			prompt,
		);
	}

	/**
	 * Refuses, with what to set and where, when `ask` could not be answered
	 * now: for what must not begin before its first question can be.
	 */
	ready(step: QuickStep = "quick_text"): void {
		const found = this.#answerer(step);
		if (found.kind === "none") throw found.reason;
	}

	/**
	 * What answers the step now: the first usable profile of its chain, and
	 * how; `none`, with why, when no profile is named or usable. Throws where
	 * the profile chosen cannot be run for it.
	 */
	#answerer(step: QuickStep): Answerer {
		const pick = this.#ports.usability.pickPurpose(step);
		const where = `設定ウインドウの Orchestrator の「${purposeRow(step)}」`;
		if (pick.kind === "exhausted") {
			const each = (reader: ReasonReader) =>
				pick.skipped
					.map(
						({ profile, unusable }) => `${profile}: ${unusable.reason[reader]}`,
					)
					.join("、");
			return {
				kind: "none",
				reason: new Refusal(
					`no profile of [orchestrator.purposes] ${step} is usable now (${each("message")}). Add one that is, or try again once one is`,
					`${purposeRow(step)}が今はどれも使えません（${each("shown")}）。${where}に使えるものを足すか、使えるようになってからもう一度試してください。`,
				),
			};
		}
		const profile =
			pick.kind === "profile"
				? this.#ports.profiles.configured(pick.profile)
				: undefined;
		if (pick.kind === "unset" || profile === undefined)
			return {
				kind: "none",
				reason: new Refusal(
					`no profile is set for ${step}: name one in [orchestrator.purposes] ${step} (settings.toml, or the Orchestrator section of Settings) and try again`,
					`${purposeRow(step)}が選ばれていません。${where}で選んでから、もう一度試してください。`,
				),
			};
		if (profile.bare === true) {
			const name = `${step} (${profile.id})`;
			if (!kindTakes(profile.kind, "bare"))
				throw new Refusal(
					`${name}: a bare ${profile.kind} profile has no one-shot mode DevHub runs (Claude's -p and Codex's exec only)`,
					`プロファイル「${profile.display_name}」は${PURPOSE_NAMES[step]}に使えません。Claude か Codex のプロファイルを選んでください。`,
				);
			if (pick.route === "api")
				throw new Refusal(
					`${name}: its plan is out and only the API key is left, which a bare profile's one-shot run does not use (it runs on the CLI's own sign-in). Add a profile with room to [orchestrator.purposes] ${step}`,
					`プロファイル「${profile.display_name}」はプランの上限に達しています。設定ウインドウの Orchestrator で、「${purposeRow(step)}」に余裕のあるプロファイルを足してください。`,
				);
			return { kind: "one-shot", profile, cli: profile.kind };
		}
		const model = this.#ports.model();
		const workspaceId = model.orchestratorWorkspaceId;
		const workspace =
			workspaceId === undefined ? undefined : model.workspace(workspaceId);
		if (workspace === undefined)
			throw new Refusal(
				`リーダーのワークスペースが開いていません。${PURPOSE_NAMES[step]}のセッションはそこで動きます`,
			);
		return { kind: "session", profile, workspaceId: workspace.id };
	}

	/**
	 * A bare profile's step as its CLI's one-shot mode (`oneShot.ts`,
	 * `bareOneShot.ts`'s `oneShotArgs`): on this Mac, the profile resolved as a
	 * launch resolves it (its command looked up, `[agents.<cli>]`'s
	 * defaults), its environment and secrets as every program of it gets
	 * them (`profileRun`; a key never in argv), on the account it would
	 * start on (`ClaudeAccounts.oneShotEnv`), in DevHub's own folder for
	 * these runs. Its session is kept with `purpose=<step>` (and the
	 * orchestrator as its `parent`) in `session-meta.json`, for `--tell
	 * session list` and the Token Manager.
	 */
	async #oneShot(
		prompt: string,
		step: QuickStep,
		configured: ConfiguredAgentProfile,
		cli: OneShotKind,
	): Promise<string> {
		const name = `${step} (${configured.id})`;
		const local = workspaceLocation({ kind: "local", path: homedir() });
		const resolved = await this.#ports.profiles.resolvedOn(
			local,
			configured.id,
			[],
			undefined,
		);
		if (resolved.kind === "failed")
			throw new Refusal(
				`${name}: ${resolved.reason.message}`,
				resolved.reason.shown,
			);
		const profile = resolved.profile;
		const runtime = runtimeFor(local);
		const started = await profileRun(
			profile,
			runtime,
			await agentShellEnvironment(profile.kind, () => runtime),
		);
		const account =
			profile.kind === "claude"
				? this.#ports.services.billing.claudeAccounts.oneShotEnv(configured.id)
				: undefined;
		const folder = join(this.#ports.userDataPath, "one-shot");
		await mkdir(folder, { recursive: true });
		const instructions = join(folder, "bare-instructions.md");
		// Codex's `exec` reads its base instructions from a file: written
		// whole and renamed over, so a run beside this one never reads it
		// half-written.
		if (cli === "codex") writeFileAtomic(instructions, BARE_INSTRUCTIONS);
		const [file, ...args] = withSecretReader(
			[profile.command, ...oneShotArgs(cli, profile.args, instructions)],
			started.secrets,
		);
		const began = Date.now();
		const took = () => `${((Date.now() - began) / 1000).toFixed(1)} s`;
		try {
			const exit = await runOneShot({
				file: file!,
				args,
				env: { ...started.env, ...account },
				cwd: folder,
				input: prompt,
				timeoutMs: QUICK_ASK_TIMEOUT_MS,
			});
			const reply = oneShotReply(cli, exit);
			if (reply.session !== undefined) this.#keep(cli, reply.session, step);
			console.log(
				`[devhub] ${name}: answered in ${took()}${reply.session === undefined ? "" : ` (session ${reply.session})`}`,
			);
			return reply.text;
		} catch (error: unknown) {
			const why = failureText(error);
			console.warn(`[devhub] ${name}: failed after ${took()}: ${why}`);
			throw new Refusal(
				`${name} の一発の実行が失敗しました: ${why}`,
				`プロファイル「${configured.display_name}」での${PURPOSE_NAMES[step]}の実行に失敗しました。${error instanceof Refusal ? error.shown : ""}もう一度試しても続くときは、設定ウインドウの Orchestrator の「${purposeRow(step)}」で別のプロファイルを選んでください。`,
				{ cause: error },
			);
		}
	}

	/** A one-shot run's session, kept as one of DevHub's own (`purpose=<step>`). */
	#keep(kind: OneShotKind, session: SessionId, step: QuickStep): void {
		if (!isSessionId(session)) {
			console.warn(
				`[devhub] ${step}: its ${kind} session ${JSON.stringify(session)} is not a session id: not kept`,
			);
			return;
		}
		const meta = ownSessionMeta(
			step,
			this.#ports.services.orchestrator.orchestratorAgentId,
		);
		this.#ports.sessions().remember(kind, session, meta, {
			name: step,
			named: false,
		});
	}

	/**
	 * A short text step's own session on a profile that is not bare: a GUI
	 * agent in the orchestrator's Workspace on `profile` — shown in the
	 * orchestrator's conversation while it runs (as the gate checker is), its
	 * session kept with `purpose=<step>` (and the orchestrator as its
	 * `parent`) once it is closed, for `--tell session list` and the Token
	 * Manager — with `prompt` queued as its first message. Its id.
	 */
	async #session(
		prompt: string,
		step: QuickStep,
		profile: ConfiguredAgentProfile,
		workspaceId: WorkspaceId,
	): Promise<AgentId> {
		return startOwnSession({
			create: () =>
				this.#ports.askForAgent({
					workspaceId,
					profileId: agentProfileId(profile.id),
					focus: "none",
					meta: ownSessionMeta(
						step,
						this.#ports.services.orchestrator.orchestratorAgentId,
					),
				}),
			hold: (id) => {
				this.#ports.ownSessions.hold(id);
			},
			close: (id) => {
				this.#ports.ownSessions.close(id);
			},
			setup: async (created) => {
				const id = parseAgentId(created);
				await this.#ports.dispatch({
					type: "rename_agent",
					agentId: id,
					name: step,
				});
				this.#ports.services.agents.adapter.queueInjection({
					agentId: id,
					text: prompt,
					origin: "orchestrator",
				});
			},
		});
	}
}
