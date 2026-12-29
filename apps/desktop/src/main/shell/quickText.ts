/**
 * One short text step of DevHub's own, `quick_text` or the screener: which
 * profile answers it, as its CLI's one-shot mode (`orchestrator/oneShot.ts`)
 * or as a session of its own (`orchestrator/quickAsk.ts`), and the session
 * it leaves behind.
 */

import { scrubSecrets } from "../../model/secretShapes.js";
import { transcriptOf } from "./agentConversations.js";
import { tookSeconds } from "../../model/amounts.js";
import { homeLocation } from "../runtime/machineHome.js";
import {
	type SessionId,
	type WorkspaceId,
	isSessionId,
	type AgentId,
} from "../../model/ids.js";
import { failureText } from "../../model/failure.js";
import type { AgentMovesPort } from "../agent/agentMoves.js";
import { mkdir } from "node:fs/promises";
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
import { Refusal } from "../../model/refusal.js";
import { BARE_INSTRUCTIONS } from "../agent/conversation/bare.js";
import {
	oneShotArgs,
	oneShotReply,
	type OneShotKind,
} from "../agent/conversation/bareOneShot.js";
import { type Answerer, quickAnswerer } from "../orchestrator/quickAnswerer.js";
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

/** What every step is told before its question: no question says it itself. */
const FROM_THE_WORDS_ALONE =
	"ツールは使わないでください。下の文面だけで答えてください。";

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

	/**
	 * What `found` answers `question` (under the one rule of every step,
	 * `FROM_THE_WORDS_ALONE`, and with any secret its words carry replaced), or why it does not: within
	 * `QUICK_STEP_LONGEST_MS` either way.
	 */
	#answered(
		question: string,
		step: QuickStep,
		found: Exclude<Answerer, { readonly kind: "none" }>,
	): Promise<string> {
		const prompt = `${FROM_THE_WORDS_ALONE}\n\n${scrubSecrets(question)}`;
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
				transcript: (agentId) =>
					transcriptOf(this.#ports.services.agents.conversations, agentId),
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

	/** What answers the step now (`quickAnswerer`). */
	#answerer(step: QuickStep): Answerer {
		const model = this.#ports.model();
		const leaders = model.orchestratorWorkspaceId;
		return quickAnswerer(step, {
			pick: this.#ports.usability.pickPurpose(step),
			configured: (id) => this.#ports.profiles.configured(id),
			workspaceId:
				leaders === undefined ? undefined : model.workspace(leaders)?.id,
		});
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
		const local = homeLocation();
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
		const took = () => tookSeconds(Date.now() - began);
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
		return startOwnSession(
			{
				create: () =>
					this.#ports.askForAgent({
						workspaceId,
						profileId: profile.id,
						focus: "none",
						meta: ownSessionMeta(
							step,
							this.#ports.services.orchestrator.orchestratorAgentId,
						),
					}),
				ownSessions: this.#ports.ownSessions,
				dispatch: this.#ports.dispatch,
				queueInjection: (words) =>
					this.#ports.services.agents.adapter.queueInjection(words),
			},
			{ name: step, first: () => ({ text: prompt, origin: "orchestrator" }) },
		);
	}
}
