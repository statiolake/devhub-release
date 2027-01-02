/**
 * The protocol adapter of an Agent's CLI. What one is made from is plain data
 * (`AdapterSpec`), so it is read off the Agent's profile where that is known
 * (main) and made where the conversation runs, in the conversation engine.
 */

import type { AsideOutcome } from "../../../model/aside.js";
import type { AsideFork, SessionForkPorts } from "./aside.js";
import { claudeAside } from "./claude/asideFork.js";
import { startedOn } from "../../../model/agentModel.js";
import type {
	AgentProfile,
	AcpKind,
	GuiAgentKind,
} from "../../../model/agentProfile.js";
import { AcpAdapter, type AcpAdapterOptions } from "./acp/adapter.js";
import { ClaudeAdapter } from "./claude/adapter.js";
import { CodexAdapter, type CodexAdapterOptions } from "./codex/adapter.js";
import type { WorkspaceWrite } from "./codex/modes.js";
import type { ProtocolAdapter } from "./protocolAdapter.js";
import { codexStructuredArgs } from "./codex/sessionArgs.js";
import { resumedSession } from "./sessionArgs.js";
import { sideOf } from "./sessionWords.js";
import type { SessionRuns } from "../../../model/conversation.js";

/** Each CLI's, with what its adapter alone asks. */
export type AdapterSpec =
	| {
			readonly kind: "claude";
			/**
			 * Names this boot of DevHub in the ids of the adapter's control
			 * requests: none repeats across restarts.
			 */
			readonly bootId: string;
			/** The model and effort its command line names (`startedOn`). */
			readonly started: SessionRuns;
	  }
	| ({ readonly kind: "codex" } & Pick<
			CodexAdapterOptions,
			| "cwd"
			| "clientVersion"
			| "resumeThreadId"
			| "forkThreadId"
			| "side"
			| "bare"
	  >)
	| ({ readonly kind: AcpKind } & Required<
			Pick<
				AcpAdapterOptions,
				"cwd" | "clientVersion" | "resumeSessionId" | "sideOf" | "startModes"
			>
	  >);

/** The adapter's spec of an Agent of `kind` launched as `profile`. */
export function adapterSpec(
	kind: GuiAgentKind,
	profile: Pick<AgentProfile, "args" | "bare">,
	context: Pick<Extract<AdapterSpec, { kind: "claude" }>, "bootId"> &
		Pick<
			Extract<AdapterSpec, { kind: AcpKind }>,
			"cwd" | "clientVersion" | "startModes"
		>,
): AdapterSpec {
	const { bootId, cwd, clientVersion, startModes } = context;
	switch (kind) {
		case "claude":
			return { kind, bootId, started: startedOn({ kind, args: profile.args }) };
		case "codex": {
			const { resumeThreadId, forkThreadId, side } = codexStructuredArgs(
				profile.args,
			);
			return {
				kind,
				cwd,
				clientVersion,
				resumeThreadId,
				forkThreadId,
				side,
				bare: profile.bare,
			};
		}
		case "opencode":
		case "cursor":
		case "acp":
			return {
				kind,
				cwd,
				clientVersion,
				resumeSessionId: resumedSession({ kind, args: profile.args }),
				sideOf: sideOf(profile.args).session,
				startModes,
			};
	}
}

/** What only Codex's adapter asks for as it goes, for it can change after the adapter is made. */
export interface CodexNow {
	/** The thread's developer instructions. */
	readonly instructions: string | undefined;
	/** Whether its CLI is started with DevHub's permission profile (`codex/modes.ts`). */
	readonly profiles: boolean;
	/**
	 * What a workspace-write sandbox of it gives, read where it is started on
	 * another: only a thread opened on that one says it.
	 */
	readonly workspace: WorkspaceWrite | undefined;
}

/** The adapter `spec` describes; `codex`: as of now, undefined for another CLI's. */
export function adapterOf(
	spec: AdapterSpec,
	codex: () => CodexNow | undefined,
): ProtocolAdapter {
	switch (spec.kind) {
		case "claude":
			return new ClaudeAdapter(spec.bootId, spec.started);
		case "codex":
			return new CodexAdapter({
				...spec,
				developerInstructions: () => codex()?.instructions,
				profiles: () => codex()?.profiles === true,
				workspace: () => codex()?.workspace,
			});
		case "opencode":
		case "cursor":
		case "acp":
			return new AcpAdapter(spec);
	}
}

/** `AsidePorts.fork`: only an Agent whose adapter answers so asks for one. */
export function forkedAside(
	kind: GuiAgentKind,
	request: AsideFork,
	ports: SessionForkPorts,
): Promise<AsideOutcome> {
	if (kind === "claude") return claudeAside(request, ports);
	throw new Error(
		`DevHub bug: a side question of a ${kind} Agent is answered by its own CLI, not by a fork of it`,
	);
}
