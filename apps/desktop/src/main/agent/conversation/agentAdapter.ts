/**
 * The protocol adapter of an Agent's CLI. What one is made from is plain data
 * (`AdapterSpec`), so it is read off the Agent's profile where that is known
 * (main) and made where the conversation runs, in the conversation engine.
 */

import type { AsideOutcome } from "../../../model/aside.js";
import type { AsideFork, ForkPorts } from "./aside.js";
import { claudeAside } from "./claude/asideFork.js";
import {
	claudeStarted,
	type AcpStartModes,
	type ClaudeStarted,
} from "../../../model/cliDefaults.js";
import type {
	AgentProfile,
	GuiAgentKind,
} from "../../../model/agentProfile.js";
import type { SessionId } from "../../../model/ids.js";
import { AcpAdapter } from "./acp/adapter.js";
import { ClaudeAdapter } from "./claude/adapter.js";
import { CodexAdapter } from "./codex/adapter.js";
import type { WorkspaceWrite } from "./codex/modes.js";
import type { ProtocolAdapter } from "./protocolAdapter.js";
import { codexStructuredArgs } from "./codex/sessionArgs.js";
import { resumedSession } from "./sessionArgs.js";

type AcpKind = Exclude<GuiAgentKind, "claude" | "codex">;

/** Each CLI's, with what its adapter alone asks. */
export type AdapterSpec =
	| {
			readonly kind: "claude";
			/** Names this boot of DevHub in the adapter's control requests. */
			readonly bootId: string;
			/** The model and effort its command line names (`claudeStarted`). */
			readonly started: ClaudeStarted;
	  }
	| {
			readonly kind: "codex";
			readonly cwd: string;
			readonly clientVersion: string;
			/** The thread the profile's arguments resume, or fork (`codexForkArgs`). */
			readonly resumeThreadId: string | undefined;
			readonly forkThreadId: string | undefined;
			/** A bare profile's thread (`codexBareThread`). */
			readonly bare: boolean;
	  }
	| {
			readonly kind: AcpKind;
			readonly cwd: string;
			readonly clientVersion: string;
			/** The session the profile's arguments resume: OpenCode's alone. */
			readonly resumeSessionId: SessionId | undefined;
			/** The mode each agent's sessions start in (`AcpAdapterOptions.startModes`). */
			readonly startModes: AcpStartModes;
	  };

/** The adapter's spec of an Agent of `kind` launched as `profile`. */
export function adapterSpec(
	kind: GuiAgentKind,
	profile: Pick<AgentProfile, "args" | "bare">,
	context: {
		readonly bootId: string;
		readonly cwd: string;
		readonly clientVersion: string;
		readonly startModes: AcpStartModes;
	},
): AdapterSpec {
	const { bootId, cwd, clientVersion, startModes } = context;
	switch (kind) {
		case "claude":
			return { kind, bootId, started: claudeStarted(profile.args) };
		case "codex": {
			const { resumeThreadId, forkThreadId } = codexStructuredArgs(
				profile.args,
			);
			return {
				kind,
				cwd,
				clientVersion,
				resumeThreadId,
				forkThreadId,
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
				resumeSessionId: resumedSession(kind, profile.args),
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

/**
 * Answers a side question of an Agent of `kind` by a process of its own
 * (`AsidePorts.fork`): only an Agent whose adapter answers so asks for one.
 */
export function forkedAside(
	kind: GuiAgentKind,
	request: AsideFork,
	ports: ForkPorts,
): Promise<AsideOutcome> {
	if (kind === "claude") return claudeAside(request, ports);
	throw new Error(
		`DevHub bug: a side question of a ${kind} Agent is answered by its own CLI, not by a fork of it`,
	);
}
