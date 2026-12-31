/**
 * One short text step of DevHub's own, run on what
 * `orchestrator/quickAnswerer.ts` picks, and the session it leaves behind.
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
import {
	type Answerer,
	quickAnswerer,
	stepOn,
} from "../orchestrator/quickAnswerer.js";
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
	purposePlace,
	type QuickStep,
} from "../../model/orchestratorPurposes.js";
import type { Operations } from "./operations.js";

export interface QuickTextPorts {
	readonly model: () => AppModel;
	readonly services: LateServices;
	readonly moves: AgentMovesPort;
	readonly profiles: Pick<AgentProfiles, "configured" | "resolvedOn">;
	readonly usability: Pick<ProfileUsability, "pickPurpose">;
	readonly ownSessions: Pick<OwnSessions, "hold" | "close">;
	readonly askForAgent: AskedAgents["ask"];
	readonly dispatch: Operations["dispatch"];
	readonly sessions: () => Pick<SessionMetaFile, "remember">;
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

	/** Undefined: no profile of the step's chain (`PURPOSE_FALLBACK`) is usable. */
	async ask(
		prompt: string,
		step: QuickStep = "quick_text",
	): Promise<string | undefined> {
		const found = this.#answerer(step);
		return found.kind === "none"
			? undefined
			: this.#answered(prompt, step, found);
	}

	/** `ask`, for who cannot go on without a reply: none usable is refused. */
	async reply(prompt: string, step: QuickStep = "quick_text"): Promise<string> {
		const found = this.#answerer(step);
		if (found.kind === "none") throw found.reason;
		return this.#answered(prompt, step, found);
	}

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
	 * Refuses when `ask` could not be answered now: for what must not begin before
	 * its first question can be.
	 */
	ready(step: QuickStep = "quick_text"): void {
		const found = this.#answerer(step);
		if (found.kind === "none") throw found.reason;
	}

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

	/** A step on a bare profile (`docs/orchestrator.md`, "quick_text steps"). */
	async #oneShot(
		prompt: string,
		step: QuickStep,
		configured: ConfiguredAgentProfile,
		cli: OneShotKind,
	): Promise<string> {
		const name = stepOn(step, configured);
		const local = homeLocation();
		const resolved = await this.#ports.profiles.resolvedOn(
			local,
			configured.id,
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
			if (reply.sessionId !== undefined) this.#keep(cli, reply.sessionId, step);
			console.log(
				`[devhub] ${name}: answered in ${took()}${reply.sessionId === undefined ? "" : ` (session ${reply.sessionId})`}`,
			);
			return reply.text;
		} catch (error: unknown) {
			const why = failureText(error);
			console.warn(`[devhub] ${name}: failed after ${took()}: ${why}`);
			throw new Refusal(
				`${name} の一発の実行が失敗しました: ${why}`,
				`プロファイル「${configured.display_name}」での${PURPOSE_NAMES[step]}の実行に失敗しました。${error instanceof Refusal ? error.shown : ""}もう一度試しても続くときは、${purposePlace(step)}で別のプロファイルを選んでください。`,
				{ cause: error },
			);
		}
	}

	#meta(step: QuickStep) {
		return ownSessionMeta(
			step,
			this.#ports.services.orchestrator.orchestratorAgentId,
		);
	}

	#keep(kind: OneShotKind, sessionId: SessionId, step: QuickStep): void {
		if (!isSessionId(sessionId)) {
			console.warn(
				`[devhub] ${step}: its ${kind} session ${JSON.stringify(sessionId)} is not a session id: not kept`,
			);
			return;
		}
		const meta = this.#meta(step);
		this.#ports
			.sessions()
			.remember({ kind, session: sessionId, meta, name: step });
	}

	/**
	 * A step on a profile that is not bare: its Agent's id
	 * (`docs/orchestrator.md`, "quick_text steps").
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
						meta: this.#meta(step),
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
